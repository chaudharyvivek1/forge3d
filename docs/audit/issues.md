# E. Prioritised issue list

Priority: **P0** blocks a production deployment · **P1** should be next · **P2**
worth doing · **P3** nice to have.
Complexity: **S** ≤ half a day · **M** 1–3 days · **L** a week or more.
"Done in 0.7.0" marks work this audit already landed, with its tests.

---

## P0 — production blockers

### ISS-01 · No authorization model (identity, ownership, scopes) — **done in 0.7.0**
- **Files:** `src/forge3d/auth.py` (new), `http_server.py`, `server.py`, `backends/registry.py`
- **Root cause:** one shared bearer token; no identity, therefore no ownership.
- **Impact:** any authenticated caller could read, convert or delete another's
  artefacts and run arbitrary Python. One leaked token = everything.
- **Solution:** principals + API keys (`FORGE3D_API_KEYS[_FILE]`, plaintext or
  `sha256:`), four scopes, `PrincipalAuthMiddleware` publishing the caller in a
  contextvar, `ScopeGuard` MCP middleware (default `write` for unknown tools),
  `exec` check at the backend choke point, per-tenant work directories when more
  than one key exists, ownership check in `_need`. Legacy token = local owner.
- **Tests:** `tests/test_auth.py` — 31 tests, including two end-to-end runs over
  real HTTP (scope refusal; two tenants cannot read each other's model).
- **Complexity:** M (landed).

### ISS-02 · A job cannot be cancelled — **done in 0.7.0**
- **Files:** `jobs.py`, `server.py`
- **Root cause:** no cancel state, no checkpoints.
- **Impact:** the only lever was killing the process, which killed every job and
  left records `running` forever.
- **Solution:** durable `Job.cancel_requested`; `request_cancel` /
  `cancel_requested` / `cancelled`; three pipeline checkpoints; `recover_stale`
  treats a cancelled-orphan as cancelled; `cancel_job` tool (`write` scope).
- **Tests:** `tests/test_cancel.py` — 15 tests, including legacy-record
  compatibility and "a finished job's history is not rewritten".
- **Complexity:** S–M (landed).

### ISS-03 · Repair reports verbs, not evidence — **done in 0.7.0**
- **Files:** `repair.py`, `server.py`
- **Root cause:** `repair()` returned `list[str]`.
- **Impact:** a caller could not tell whether the model was broken, whether it is
  fixed, or whether the repair silently resized the part — the exact failure the
  project's own rules forbid.
- **Solution:** `repair_report()` — validation before *and* after, actions,
  bounding-box drift with a 0.5 mm tolerance, `verdict` of `repaired` / `clean` /
  `incomplete` / `review`, `original_preserved`. `repair_model` gains `profile=`
  and returns it.
- **Tests:** `tests/test_repair_report.py` — 9 tests.
- **Complexity:** S (landed).

---

## P1 — next

### ISS-04 · `create_model` blocks the request for the whole generation
- **Files:** `server.py` (`create_model`, `_run_generation_pipeline`)
- **Root cause:** the pipeline runs inside the tool call.
- **Impact:** a 5-minute hosted generation behind a 60-second client timeout is
  lost to the client although it finishes on the server. The job model already
  supports polling, so this is a transport mismatch, not a design flaw.
- **Solution:** `async_create_model(...)` → creates the job, starts a worker
  thread, returns `{job_id, status: "running", poll: "get_job"}` immediately.
  Reuse the existing semaphore for admission control. Keep `create_model`
  synchronous for compatibility.
- **Tests:** start, poll to `succeeded`, assert the slot is released on failure;
  a cancel while queued; two concurrent async jobs do not exceed the limit.
- **Complexity:** M.

### ISS-05 · CadQuery/STEP path is never exercised in CI
- **Files:** `.github/workflows/ci.yml`, `backends/cadquery_backend.py` (33 % cover)
- **Root cause:** the engine job installs OpenSCAD only.
- **Impact:** the only B-rep/STEP route — the one CAD users care about — is
  unverified on every commit.
- **Solution:** add a matrix leg that `pip install cadquery` and runs
  `-k "cadquery or step or cad"`; assert a STEP file is produced and re-readable
  by trimesh's STEP reader if available, else assert non-zero size and a valid
  header.
- **Tests:** the CI job itself, plus a `test_step_export_roundtrip`.
- **Complexity:** S–M.

### ISS-06 · Untrusted code runs in-process on stdio
- **Files:** `config.py` (`resolved_exec_mode`), `backends/procedural.py`
- **Root cause:** `auto` prefers speed for a locally-started server.
- **Impact:** agent code shares the interpreter with the server, its environment
  and its provider keys; a timeout cannot stop it.
- **Solution:** when a caller is authenticated (non-local principal), force
  `subprocess` regardless of transport, and default `FORGE3D_MEM_LIMIT_MB` to
  2048 in that mode. Keep `inprocess` for the local owner.
- **Tests:** an authenticated key gets subprocess mode; a runaway loop is killed
  by the timeout and the job is marked failed, not left `running`.
- **Complexity:** S.

### ISS-07 · `sandbox_runner.py` has no direct tests
- **Files:** `tests/`, `sandbox_runner.py`
- **Root cause:** coverage cannot see a child process.
- **Impact:** the isolation code is the code most worth testing and the least
  tested.
- **Solution:** drive it as a CLI (`python -m forge3d.sandbox_runner ...`) in a
  test: assert a memory bomb is killed with a non-zero exit, a timeout kills the
  child, a normal script returns 0 and writes its output path, and the child's
  environment excludes provider keys.
- **Complexity:** S.

### ISS-08 · No type checking in CI
- **Files:** `.github/workflows/ci.yml`, `pyproject.toml`
- **Solution:** add `mypy` with `--ignore-missing-imports`, start from `src/`
  only, and fix forward rather than gating on `--strict` immediately.
- **Complexity:** M (the fixing, not the wiring).

---

## P2 — worth doing

### ISS-09 · `server.py` holds four responsibilities
Split the path policy (`_need`, `_safe_out`, `_avoid_overwrite`) into
`paths.py`, and the pipeline into `pipeline.py`. Pure move, no behaviour change;
`server.py` drops to ~700 lines. **Complexity:** M.

### ISS-10 · The CLI duplicates the pipeline
`cli.py` re-implements create→validate→render (54 % coverage). Call the shared
pipeline and let the CLI be argument parsing plus printing. **Complexity:** M.

### ISS-11 · No content-addressed cache
Key on `(spec, backend, source hash)`; reuse the job store for identity; always
allow `force=True`. A wrong cache is worse than none, so ship it with an
invalidation test. **Complexity:** M.

### ISS-12 · 3MF cannot be written
`READABLE` includes `.3mf`, `WRITABLE` does not. Either implement via an optional
dependency (`lib3mf`) or state it in the docs (currently the docs simply do not
mention 3MF export, which is honest but silent). **Complexity:** M.

### ISS-13 · No per-object ACL
Tenancy is a directory boundary; two keys cannot share one project. Add an
optional `project` field on artefacts with an owner list. **Complexity:** L.

### ISS-14 · Work-directory and job-file permissions
`0o700` / `0o600` on POSIX. **Complexity:** S.

### ISS-15 · No benchmarks
Add `tests/bench/` with a fixed procedural chair, a 200k-face decimation and a
GLB round-trip; record time and peak RSS in CI as an artifact (not a gate).
**Complexity:** M.

### ISS-16 · Deployment is thin
Dockerfile exists; add a compose example with a reverse proxy (TLS, per-key
limits) and a documented health-check contract. **Complexity:** M.

---

## P3 — nice to have

| # | Issue | Complexity |
|---|---|---|
| ISS-17 | `handoff` and `context` build two shapes of "model summary" — unify | S |
| ISS-18 | Self-intersection detection (O(n²); needs a spatial index or manifold3d) | M |
| ISS-19 | `pip-audit` + Dependabot in CI | S |
| ISS-20 | `FORGE3D_ALLOW_OUTSIDE_WORKDIR` should be refused when `TRANSPORT=http` | S |
| ISS-21 | Centralise troubleshooting into `docs/troubleshooting.md` | S |
| ISS-22 | Windows path/`.exe` handling in `find_binary` is only covered on CI | S |
