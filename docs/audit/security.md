# C. Security audit

Scope: the whole repository at `f6fe6b4`, with v0.7.0 changes included where they
close a finding. Findings are stated as they were **before** the v0.7.0 work,
with the remediation recorded underneath each. Nothing here is rated critical;
that is a measured judgement, not politeness — see §5 for the reasoning.

Severity scale: **critical** = remote code execution or data breach on a default
configuration; **high** = requires an exposed surface but is directly exploitable;
**medium** = needs a mistake in deployment or a second condition; **low** =
hardening.

---

## 1. Critical

**None found.**

The reason is architectural rather than lucky: forge3d binds loopback by default,
refuses a public bind without a credential, forces subprocess isolation when
serving HTTP, and does not shell out with `shell=True` anywhere. `create_model`
with arbitrary Python is remote code execution *by design* on a stdio server the
user started themselves, and is gated behind `FORGE3D_ALLOW_CODE_EXEC` plus (from
v0.7.0) the `exec` scope.

---

## 2. High

### H1 — One shared token authenticated everyone, and authorized everyone
**Files:** `http_server.py` (before v0.7.0)
**Root cause:** `BearerAuthMiddleware` compared the presented header against one
process-wide secret. There was no identity, so there could be no ownership.
**Impact:** on a shared deployment, caller B could `inspect_model`,
`validate_model`, `convert_model` or `make_viewer` on caller A's mesh by naming
its path; `get_job`/`list_jobs` returned every job in the work directory. Any
caller could also run arbitrary Python (`create_model` with a `source`) whatever
they were "supposed" to do. One leaked token = total compromise.
**Remediation (v0.7.0, verified end to end over real HTTP):**
`auth.py` adds `Principal` + `ApiKeyRegistry` (`FORGE3D_API_KEYS` /
`FORGE3D_API_KEYS_FILE`, plaintext or `sha256:`-prefixed), four scopes
(`read`, `write`, `exec`, `admin`), a `PrincipalAuthMiddleware` that publishes
the caller in a contextvar, a `ScopeGuard` MCP middleware that refuses
unscoped tool calls, an `exec` check at the single backend choke point, and
per-tenant work directories when more than one key exists. `_need()` now refuses
reads outside the caller's own tree. The legacy single token still works and is
treated as the local owner — so the fix is additive, not a breaking change.
**Residual:** there is still no per-object ACL. Isolation is a directory
boundary; two keys cannot be given shared access to one project. That is a
deliberate simplification (see roadmap, v0.9).

### H2 — No way to stop a running job
**Files:** `jobs.py`, `server.py` (before v0.7.0)
**Root cause:** the job record had no cancel state and the pipeline had no
checkpoints.
**Impact:** an operator's only lever was to kill the server, which left the job
`running` and the caller polling something that would never finish, and which
also killed every *other* job in the process. A hostile caller could start
expensive generations and make them unkillable.
**Remediation (v0.7.0):** `Job.cancel_requested` (durable, so it survives a
restart and works across processes sharing a work directory),
`JobStore.request_cancel` / `cancel_requested` / `cancelled`, three pipeline
checkpoints, `recover_stale` treating a cancelled-but-orphaned job as cancelled
rather than interrupted, and a `cancel_job` tool scoped to `write`.
**Residual, stated in the tool description:** cancellation is cooperative. A job
already inside a Blender or hosted call is not interrupted mid-call; the rest of
the pipeline does not run. Claiming otherwise would be a lie that still bills.

---

## 3. Medium

### M1 — Untrusted code can share the interpreter with the server
**Files:** `config.py`, `backends/procedural.py`, `sandbox_runner.py`
**Root cause:** `FORGE3D_EXEC_MODE=auto` chooses `inprocess` on stdio, and
`inprocess` means `exec()` in the server's own process.
**Impact:** agent-supplied code can read the server's memory, its environment
(including provider API keys) and its open files. A timeout can only abandon the
thread; the code keeps running.
**Remediation:** already partially in place — HTTP mode forces `subprocess`;
`sandbox_runner` applies rlimits and attempts `bwrap`/`unshare`. **Recommendation
(open):** make `subprocess` the default for *any* backend that executes user code
when the caller is authenticated, and default `FORGE3D_MEM_LIMIT_MB` to a
non-zero value in that case. Do not describe process isolation as a security
boundary — the docs already say this, keep saying it.

### M2 — Denial of service through resource consumption
**Files:** `server.py` (semaphore), `image_backend.py`, `netguard.py`,
`platform_support.run`
**Root cause:** concurrency is bounded (2 by default) and network payloads are
capped, but a single job may consume unbounded memory: a very high face-count
mesh, a decimation, a large image relief. `FORGE3D_MEM_LIMIT_MB` defaults to 0
(off).
**Impact:** one caller can OOM the server process, taking every tenant with it.
**Remediation:** partial — size and pixel caps in `netguard`, face budgets in
`validate`, timeouts everywhere. **Recommendation (open):** default
`FORGE3D_MEM_LIMIT_MB` to something finite (2048) in `subprocess` mode, and add a
per-tenant job-rate cap in the rate limiter (today it is per-token, which is
already per-tenant once keys are used — verified — so this is mostly the memory
default).

### M3 — Secrets in the process environment
**Files:** `providers/base.py`, `config.py`, `platform_support.child_env`
**Root cause:** provider keys arrive as environment variables and `child_env`
passes a filtered environment to children. `doctor` reports only whether a
variable is set.
**Impact:** low-moderate. A child process that a caller can influence
(Blender/OpenSCAD script) inherits the filtered env; if the filter is ever
loosened, keys leak into a subprocess.
**Remediation:** `child_env` is an allowlist — keep it one, and add a test that
asserts `FORGE3D_HOSTED_KEY`/`MESHY_API_KEY`/`TRIPO_API_KEY`/`RODIN_API_KEY` are
**absent** from the child environment. (Test exists for the mechanism; extend the
assertion list when a new provider key is added.)

### M4 — Job records are world-readable on a shared work directory
**Files:** `jobs.py`, `platform_support.atomic_write`
**Root cause:** records are written with the process umask, under a directory
created with default permissions.
**Impact:** on a multi-user host, another local user can read job specs, output
paths and error text (which can include provider responses).
**Remediation:** partial — per-tenant directories (v0.7.0) separate tenants of
the *same* server. **Recommendation (open):** create the work directory and job
files with `0o700`/`0o600` on POSIX.

---

## 4. Low / hardening

| # | Finding | Note |
|---|---|---|
| L1 | `FORGE3D_ALLOW_OUTSIDE_WORKDIR=1` disables the write boundary entirely | documented as local-CLI-only; consider refusing it when `FORGE3D_TRANSPORT=http` |
| L2 | Rate limiter state is per-process and keyed by the first 9 characters of the token | fine for one process; move to the proxy for multi-process (already documented) |
| L3 | No CSRF protection | the transport is a JSON-RPC API with bearer auth, not a cookie session; not applicable |
| L4 | `uvicorn` serves plaintext | documented: TLS belongs in a reverse proxy; the startup banner says "http" on purpose |
| L5 | No archive extraction anywhere | `unzip`/`tar` are never called on user input, so the zip-slip class does not apply (verified by grep) |
| L6 | Dependencies are pinned by minimum, not by hash | add `pip-audit` to CI; the surface is small (7 direct deps) |
| L7 | `hmac.compare_digest` over the whole key set is O(n) per request | irrelevant below thousands of keys; noted so nobody "optimises" it into an early-exit |

---

## 5. Why there is no critical finding

The usual critical classes and their status in this codebase:

| Class | Status |
|---|---|
| Command injection | `subprocess` is always called with an argument list; `shell=True` appears nowhere (grep-verified). OpenSCAD source is written to a file and passed as a path, not as `-D` arguments. |
| Path traversal | every output path goes through `_safe_out` (`resolve()` + `is_relative_to`), so a planted symlink is refused; every *input* path goes through `_need` (existence, type, and since v0.7.0 ownership). |
| SSRF | `netguard` requires `ip.is_global`, pins the validated IP for the connection while keeping the hostname for TLS, re-validates redirects, caps bytes and pixels, and refuses proxied fetches by default. |
| Unsafe deserialisation | no `pickle`, no `yaml.load`, no `eval` outside the deliberate procedural backend. |
| Secret leakage | `doctor` reports presence, not values; logs carry tool name, timing and status. |
| Default exposure | loopback by default; public bind without a credential is a hard `SystemExit`. |

That is a strong posture for a 0.6 project, and it is why the audit's highest
severity is *high*, not *critical*: the remaining holes needed a shared
deployment to matter, and one of the two is now closed.

---

## 6. Recommended security test additions (some now landed)

| Test | Status |
|---|---|
| read-only key cannot call a write tool | **landed** (`tests/test_auth.py`) |
| two keys get separate work directories, and one cannot read the other's model | **landed**, over real HTTP |
| `exec` scope required for code backends; not required for image/openscad/hosted | **landed** |
| legacy token still works as owner | **landed** |
| cancel of a finished job does not rewrite history | **landed** |
| child environment excludes provider keys | partially (extend the list) |
| work-directory permissions are `0700` | **open** |
| a 100 MB image is refused before it is read into memory | exists (`netguard` caps); add an explicit regression |
