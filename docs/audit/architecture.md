# A. Repository architecture

Verified against the tree at `f6fe6b4`; line counts are `wc -l` on the sources.

## 1. Shape of the system

```
                 ┌───────────────────────────────────────────────┐
  agent / human  │  cli.py            server.py                  │
  ──────────────►│  forge3d ...       forge3d-mcp (stdio)         │
                 │                    forge3d-mcp --http  (ASGI)  │
                 └───────────────┬───────────────────────────────┘
                                 │  21 → 22 MCP tools, one JSON dict each
                                 ▼
        ┌────────────────────────────────────────────────────────┐
        │  the pipeline (server._run_generation_pipeline)        │
        │  spec → backends.run → meshio.load → validate          │
        │       → render → viewer → context.card → jobs.finish   │
        └───┬───────────┬──────────┬──────────┬─────────────────┘
            │           │          │          │
     ┌──────▼─────┐ ┌───▼────┐ ┌───▼─────┐ ┌──▼──────────┐
     │ backends/  │ │validate│ │ repair  │ │ render/     │
     │ 6 engines  │ │ .py    │ │ .py     │ │ viewer/     │
     └──────┬─────┘ └────────┘ └─────────┘ │ context     │
            │                              └─────────────┘
     ┌──────▼──────────────────┐   ┌───────────────────────┐
     │ procedural │ openscad   │   │ providers/            │
     │ blender    │ cadquery   │   │ meshy tripo rodin     │
     │ image      │ hosted ────┼──►│ generic               │
     └────────────┴────────────┘   └───────────┬───────────┘
                                               │
                                     ┌─────────▼─────────┐
                                     │ netguard.py       │
                                     │ SSRF + size caps  │
                                     └───────────────────┘
```

## 2. Modules, by layer

| Layer | Modules | Lines | Responsibility |
|---|---|---:|---|
| Contract | `spec.py` | 154 | `ModelSpec` — the brief as data: units, dimensions, purpose, budget, mode |
| Engines | `backends/` (8 files) | 1,003 | one `Backend` interface, six implementations, `auto` routing |
| Providers | `providers/` (6 files) | 826 | hosted text-to-3D adapters and their shared HTTP/retry base |
| Quality | `validate.py`, `repair.py`, `meshio.py` | 490 | profile-based acceptance, conservative repair, format I/O |
| Presentation | `render.py`, `viewer.py`, `context.py` | 396 | PNG previews, single-file Three.js page, compact model card |
| Agent surface | `server.py` | 1,066 → 1,200 | MCP tools, path policy, concurrency slots, job pipeline |
| Transport | `http_server.py`, `cli.py` | 744 | auth middleware, rate limiting, health, access log; CLI |
| Runtime | `jobs.py`, `config.py`, `platform_support.py`, `sandbox_runner.py` | 903 | durable job records, settings, subprocess isolation |
| Safety | `netguard.py` | 419 | outbound fetch policy: address allowlist, pinning, size caps |
| Handoff | `handoff.py` | 174 | multi-agent packet + checklists |
| Geometry library | `geometry/` | 1,097 | mathematical surfaces and planet builders |
| **v0.7.0** Auth | `auth.py` | 330 | principals, scopes, tenancy |

Dependency direction is clean and one-way: `server → {backends, providers,
validate, repair, render, viewer, context, jobs}`, and nothing below `server`
imports it. `auth.py` is a leaf that `server`, `http_server` and
`backends/registry` import; it imports nothing from the package. There are no
circular imports at module scope (three deferred imports inside functions —
`backends/registry` → `config`/`auth`, `http_server` → `auth`/`jobs` — are
deliberate and avoid a cycle through `server`).

## 3. Data flow, one generation

1. `create_model` builds a `ModelSpec`, writes a **job record** (`jobs.py`,
   one JSON file per job under `<workdir>/jobs/`), then takes a **concurrency
   slot** (`BoundedSemaphore`, `FORGE3D_MAX_CONCURRENT`, default 2, with a
   bounded wait so overload surfaces as an error rather than a client timeout).
2. `backends.run` resolves `auto` → a concrete engine (`resolve_auto`), refuses
   `mode='local'` + hosted and `mode='cloud'` + local (`mode_violation`), then
   applies the **execution policy** (`FORGE3D_ALLOW_CODE_EXEC`) and, since
   v0.7.0, the **`exec` scope**.
3. The engine writes a mesh into a job-scoped directory
   (`models/<name>/<job id>/`), so two concurrent "chair" builds cannot collide.
4. `meshio.load` re-opens the file — the pipeline validates what is *on disk*,
   not what the engine claims it made.
5. `validate.validate(profile=purpose)` runs the profile's checks and returns
   `Check` objects with `severity` and a `hint` naming the fix.
6. Previews (`render`, matplotlib) and a viewer page (`viewer`, one HTML file)
   are best-effort: a failure is logged into the job, never fatal.
7. `context.model_card` produces the compact summary; the job is finished with
   the output path and face count. The slot is released in `finally`.

The whole pipeline is wrapped in one slot on purpose: an earlier version
released it after generation, so N callers could generate while N more
post-processed.

## 4. Execution flow for untrusted code

Agent-supplied Python is the most capable path and the most dangerous. The
policy is a single switch evaluated at one place, with three modes:

| `FORGE3D_EXEC_MODE` | Where code runs | Cancellation | Memory ceiling |
|---|---|---|---|
| `inprocess` | `exec()` in the server process | none (abandons the thread) | none |
| `subprocess` | child process via `sandbox_runner.py` | real (kill) | `RLIMIT_AS` |
| `auto` (default) | `inprocess` on stdio, `subprocess` on HTTP | — | — |

`sandbox_runner` additionally attempts `bwrap`/`unshare` when available
(`FORGE3D_SANDBOX=auto|bwrap|unshare|rlimit|none`). This is **process isolation,
not a security boundary**: a determined payload shares the kernel and, in
`inprocess` mode, the interpreter. [security.md](security.md) says so plainly
and so does the code's own docstrings.

## 5. Job model

`jobs.py` is a file-backed store, not a queue: `create/get/list/save/touch/
finish/fail`, a process-wide lock, atomic writes, a shared heartbeat ticker that
keeps a long job from looking stale, and `recover_stale` to mark jobs orphaned
by a crash. Statuses: `queued`, `running`, `succeeded`, `failed`, `uncertain`,
and (v0.7.0) `cancelled`.

`uncertain` is the interesting one: a hosted submission whose outcome is unknown
is recorded as uncertain, not failed, because retrying a `failed` job is normal
and retrying an `uncertain` one bills the user twice.

**What it is not:** there is no work queue, no worker pool and no scheduler. A
job runs inside the tool call that created it. That is a deliberate choice —
the MCP client is the scheduler, and adding Redis would buy nothing until there
is more than one server process. [roadmap.md](roadmap.md) keeps it that way
until a concrete need appears.

## 6. Dependency map

Runtime: `trimesh`, `numpy`, `scipy`, `networkx` (trimesh repair walks the
face-adjacency graph), `fastmcp`, `pillow`, `requests`.
Optional: `matplotlib` (previews), `uvicorn` (HTTP), `cadquery` (B-rep/STEP),
`fast-simplification` (decimation), `manifold3d` (booleans).
External binaries: `openscad`, `blender` — both optional, both detected, never
assumed. `doctor` reports what is actually present rather than what the docs
hope for.

Dependency weight is reasonable for the capability: 7 required packages, none
exotic, all with wheels on the three supported platforms. The one arguable
addition is `fastmcp` (which pulls the MCP SDK); it is also the entire product
surface, so it earns its place.

## 7. Architectural inconsistencies found

| # | Finding | Severity |
|---|---|---|
| A1 | `handoff.py` and `context.py` both build "what this model is" summaries with different keys — two shapes for one concept. Low impact, real duplication. | low |
| A2 | `cli.py` re-implements parts of the pipeline (create → validate → render) instead of calling `server._run_generation_pipeline`. The duplication is why CLI coverage is 54 % while the server is 82 %. | medium |
| A3 | `providers/` and `backends/hosted.py` split one concept across two layers: a provider is an API client, a backend is an engine, and `hosted` is the only backend that is a provider. Correct, but a reader must learn it twice. | low |
| A4 | `config.Settings` is a flat dataclass with 20 fields; the auth registry is read from the environment directly rather than through it, because a registry is a *credential store* and must be re-read per request in tests. Documented in `auth.registry()`. | low |
| A5 | `sandbox_runner.py` is 0 % covered by the suite (it runs as a separate process, so coverage cannot see it); its behaviour is verified only through its parent's tests. | medium |
