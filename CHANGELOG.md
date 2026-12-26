# Changelog

All notable changes to this project. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is
[SemVer](https://semver.org/).

## [0.7.1] — 2026-12-26

### Changed

- the release workflow falls back to a `PYPI_API_TOKEN` secret when PyPI trusted
  publishing is not configured, so a tag push still publishes
- CI keeps the release build green until the trusted publisher exists

## [0.7.0] — 2026-11-18

The audit release. A full read of the repository produced seven reports
(`docs/audit/`) and three changes that the reports demanded: an authorization
model, job cancellation, and repair evidence. Nothing else in the pipeline was
rewritten — the geometry, validation, viewer and transport layers are unchanged.

### Added — authorization: principals, scopes, tenancy

`FORGE3D_HTTP_TOKEN` answered "may this caller in at all" and nothing else. Every
authenticated caller was the same person: they could read each other's meshes by
path, list each other's jobs, and run arbitrary Python on the host. One leaked
token was total compromise.

New `auth.py`:

- **API keys → principals.** `FORGE3D_API_KEYS` (inline JSON) or
  `FORGE3D_API_KEYS_FILE`. Plaintext keys or `sha256:<hex>`; compared by digest
  with `hmac.compare_digest` across the whole set, so there is no early exit to
  turn into a token oracle. `describe()` returns ids and scopes, never keys.
- **Four scopes** — `read`, `write`, `exec`, `admin` — enforced by a `ScopeGuard`
  MCP middleware, per tool. A tool with no declared scope is treated as `write`,
  so a tool added later is closed by default. `doctor` needs `admin` because it
  discloses the host's inventory.
- **`exec`** is checked at `backends.registry.run`, the single dispatch point,
  next to the existing `FORGE3D_ALLOW_CODE_EXEC` policy: a key that may create
  models may not necessarily run code on your host.
- **Per-tenant work directories.** With more than one key, a principal's
  artefacts live in `<workdir>/tenants/<id>`, and `_need()` refuses reads outside
  it. A guessed path is no longer enough to fetch someone else's model.
- The single token still works, as the local owner. Existing deployments are
  unaffected; nothing needs migrating.

### Added — job cancellation

A generation could only be abandoned by killing the server, which also killed
every other job and left the record `running` forever.

- `Job.cancel_requested` — durable, so a cancel survives a restart and works
  across processes sharing a work directory;
- `JobStore.request_cancel` / `cancel_requested` / `cancelled`, and a `cancelled`
  status distinct from `failed` (nothing went wrong);
- three pipeline checkpoints: before generation, after generation, before
  post-processing;
- `recover_stale` records a cancelled-but-orphaned job as `cancelled`, not
  `interrupted`;
- new `cancel_job` tool (`write` scope). Cancelling a job that already finished
  reports `finished` and does **not** rewrite its record — the file exists and
  the caller may be using it.

Cancellation is cooperative and the tool description says so: a job inside a
Blender or hosted call is not interrupted mid-call, but nothing after it runs.

### Added — `repair_report`: evidence, not verbs

`repair_model` returned `["merged duplicate vertices", "filled holes"]`. It could
not say whether the model was broken, whether it is fixed, or whether the repair
moved the part's dimensions — which is exactly what the project's own rules
forbid silently doing.

`repair.repair_report()` validates before *and* after, measures the bounding box
both times, and returns a verdict:

| verdict | meaning |
|---|---|
| `repaired` | failed validation before, passes now |
| `clean` | already passed; repairs were cosmetic or none |
| `incomplete` | still failing — rebuild, do not patch |
| `review` | **the bounding box moved by more than 0.5 mm**; the original is the safer artefact |

`repair_model` gains `profile=` and returns the report, `verdict` and a `next`
hint. The input file is still never overwritten.

### Documentation

- `docs/audit/` — architecture, feature verification, security audit, engineering
  quality, prioritised issues, roadmap (v0.7 → v2.0) and per-dimension ratings.
  Findings are marked verified or assumed; no provider was called live.
- `docs/security.md` — the shared-token section now documents the key/scope model
  and states the remaining limits (no per-object ACL, no accounts, no TLS).
- `README.md` — keyed HTTP setup, the scope table, `cancel_job` and the repair
  verdict in the tool table, corrected tool count.
- `skill/SKILL.md` — how to read a `repair_report`, when to stop, and a correction:
  3MF can be read but **not** written, so do not promise it.
- `.env.example` — `FORGE3D_API_KEYS` / `FORGE3D_API_KEYS_FILE` with the scope
  meanings.

### Tests

519 passing (was 459), 5 skipped, 82 % statement coverage.

- `tests/test_auth.py` (31) — registry parsing (both shapes, hashed keys, unknown
  scopes rejected), constant-time authentication, the scope table staying in sync
  with the registered tools, tenant directories, `exec` gating, and two **end-to-end
  runs over real HTTP**: a read-only key refused a write tool, and two keys that
  cannot read each other's models.
- `tests/test_cancel.py` (15) — durable flag, finished-job refusal, legacy records
  without the field, heartbeat and stale-recovery interaction, pipeline
  checkpoints.
- `tests/test_repair_report.py` (9) — repaired/clean/incomplete verdicts,
  dimension drift, JSON-serialisable output, and that `repair_model` never
  overwrites its input.

### Compatibility

Additive. No tool was removed or renamed, no response key was removed, and a
single-token deployment behaves exactly as before. `Job` gained a field with a
default, so records written by 0.6.x load unchanged (tested).

## [0.6.7] — 2026-11-01

Usability pass, from running the tool the way a new user would rather than reading
the code. Four defects, one of them in our own instructions.

### Fixed — `forge3d demo` recommended a command that cannot work

It printed "try `forge3d create --prompt 'a chair' --backend procedural`". That
backend needs source code, so the first command a new user runs after the demo
failed. `create` now takes `--shape` (and repeatable `--param KEY=VALUE`), and the
hint points at a command that works.

### Fixed — a catalogue entry crashed `create_shape`

`list_shapes()` returns catalogue entries, so the obvious copy-paste —
`create_shape(shape=entry)` — died with
`AttributeError: 'dict' object has no attribute 'strip'`. It now accepts the entry,
uses its `name`, and merges its default `params` (an explicit `params=` still
wins). A non-string, non-entry value returns a clean error naming the fix.

### Fixed — a mistyped path printed a traceback

`forge3d validate /tmp/nope.glb` and an unsupported extension both dumped a stack
trace. The CLI now catches `MeshError` and the filesystem errors and prints one
line: `forge3d: no such file: /tmp/nope.glb`.

### Fixed — `providers --check` exited non-zero when nothing was configured

A status check that fails looks like a crash. It now reports
`N/M provider(s) ready` and exits 0; a CI gate should read the `ready` array.

### Added — `python -m forge3d`

There was no `__main__.py`, so `python -m forge3d` failed with "No module named
forge3d.__main__" — the first thing to try when the console script is not on PATH.

### Added — automated PyPI publishing

`.github/workflows/release.yml` builds, runs `twine check`, installs the wheel in a
clean venv and smoke-tests it, then publishes via PyPI **trusted publishing** on a
`v*` tag. No long-lived token. See the workflow header for the one-time PyPI setup.

### Tests

459 passing (was 445). New `tests/test_cli_ux.py` (14) covers the catalogue
round-trip for every family, `create --shape`, the usage error for a malformed
`--param`, no-traceback behaviour for bad paths, the `--check` exit code, and the
demo hint naming a command that works.

## [0.6.6] — 2026-11-01

Output-path confinement. Three bugs found by running the tools, all reachable from
the MCP surface and therefore from an untrusted HTTP caller.

### Fixed — tools could write anywhere on disk

`make_viewer`, `make_scene_viewer`, `create_handoff`, `repair_model` and
`convert_model` all accepted an output path and wrote to it verbatim.
`make_viewer(out_html="/tmp/x.html")` wrote to `/tmp`. On a laptop that is
convenience; with `forge3d serve` the caller is not necessarily trusted, and an
arbitrary-write primitive is a way to plant a cron entry or overwrite an
authorised-keys file.

All five now go through one helper, `_safe_out()`, which resolves the path and
refuses anything outside `FORGE3D_WORKDIR`. `resolve()` follows symlinks, so a
link planted inside the work directory that points out is refused as well.
`create_handoff` checks its sibling `.md` too — the markdown would otherwise have
slipped past the guard.

Local CLI use is unaffected: `forge3d viewer --out /tmp/x.html` still works,
because the CLI calls the engine directly and never had a trust boundary to
enforce. `FORGE3D_ALLOW_OUTSIDE_WORKDIR=1` opens the guard for local scripts and
must never be set on a server.

### Fixed — `convert_model` could overwrite its own input

Converting a `.glb` to `glb` with `out_path` equal to the input re-exported the
file in place: the bytes changed and materials could be dropped. Both
`convert_model` and `repair_model` now detect that case and write
`<name>_converted.<ext>` / `<name>_repaired.glb` instead. The input is never
modified.

Default destinations also moved inside the work directory
(`<workdir>/converted/`, `<workdir>/repaired/`). They used to be written next to
the input, which meant converting a caller-supplied file littered the caller's
directory — and, now, would have been refused anyway.

### Fixed — `make_viewer(None)` raised `TypeError`

`_need()` now type-checks before touching `pathlib` and returns
`{"ok": false, "error": "path must be a string, got NoneType"}`. The MCP schema
normally prevents this; a direct Python call did not.

### Tests

445 passing (was 428). New `tests/test_output_paths.py` (17) covers each of the
five tools refusing an outside path, a symlink escape, the default staying inside
the work directory, the opt-in escape hatch, convert and repair not touching their
input, and non-string paths reporting cleanly.

## [0.6.5] — 2026-11-01

Pipeline reliability hardening. Two defects, both confirmed against the source
before changing anything, plus a third found while verifying them.

### Fixed — the concurrency slot now covers the whole pipeline

The slot was released as soon as the backend returned, so mesh re-opening,
validation, preview rendering and viewer generation all ran *outside* the limit.
With `FORGE3D_MAX_CONCURRENT=2` you could have four pipelines in flight.

`create_model` now acquires once and releases once, in a `finally`, around a new
`_run_generation_pipeline()`. Every exit path — backend exception, unreadable
output, validation error, preview failure, viewer failure, success — goes through
that single release. Post-processing is inside the slot because it is part of
generating a model; unrelated work (job lookup, listing) is not.

### Fixed — image temp directories are cleaned up even when loading fails

`_load_image()` ran *before* the `try/finally`, so a corrupt or unsupported image
returned early and left the downloaded file on disk permanently. The cleanup
region now starts the moment `_resolve_image()` succeeds and covers loading and
every later stage. It remains request-local: `temp_dir` is `None` for a
caller-supplied path, so an input file is never deleted.

### Fixed — one heartbeat thread per process, not per job

Found while verifying the above: `auto_heartbeat()` started a thread per job that
slept a full interval (20 s) before its first check, so every generation left a
live thread behind. Under load this exhausted the thread pool — the full test
suite failed with `can't start new thread` and a `MemoryError` inside pytest.
A single shared ticker now touches every registered job, with a cadence adapted to
the smallest registered interval.

### Fixed — image file handles are released before cleanup

`_load_image()` now opens the file in a context manager. On Windows `rmtree`
cannot delete a directory while a handle inside it is open, and an unclosed PIL
image keeps one until garbage collection. The returned object is a converted copy,
so closing the source is safe.

### Tests

427 passing (was 409). Two new suites:

- `tests/test_pipeline_slots.py` (10) — a second generation is refused while the
  first renders previews or validates; success, backend exception, unreadable
  output, validation exception, preview failure, viewer failure and repeated
  failures all release the slot; and the release happens exactly once. Ordering is
  proved with events, not sleeps.
- `tests/test_image_cleanup.py` (8) — temp dir removed on decode failure and on
  unsupported formats, removed after success, caller-owned files preserved,
  concurrent requests independent, cleanup after a later stage raises, and the
  file handle is released.

### Not in this release

No STDIO interface, no MCP transport changes, no cloud platform, no agent
orchestration. `create_model` still blocks; the asynchronous job API remains
planned for a later version (`forge3d-v0.7.0-PLAN.md`).

## [0.6.4] — 2026-11-01

CI and concurrency, as the third review recommended before any new features. Two
real races fixed, and the CI failure caused by my own environment-dependent test.

### Fixed — concurrency

- **Two concurrent image generations deleted each other's reference image.** Temp
  directories were tracked in a module-global list, and `_cleanup_temp()` popped
  *every* entry — so whichever generation finished first removed the files the
  other was still reading. Cleanup is now request-local: `_resolve_image` returns
  `(path, temp_dir)` and each call removes only its own.
- **Job listing raced with concurrent writers.** `atomic_write` used the target's
  suffix for its temp file, so a temp file was named `.forge3d-XXXX.json` and
  matched the `*.json` glob that `JobStore.list()` scans. A concurrent
  `os.replace` then made `stat()` raise `FileNotFoundError` mid-sort, taking down
  the whole `create_model` call — reproduced with three parallel generations.
  Temp files now use `.tmp`, and the scan skips files that vanish.
- **A heartbeat refreshed finished jobs.** `touch()` wrote a new timestamp for any
  job, including one already `succeeded`, so "has this job stopped?" was
  unanswerable and the test for it was racy on macOS. `touch()` now ignores
  terminal jobs.
- The concurrency slot was already released in a `finally`; a test now pins that,
  because a leaked slot wedges the server after a single backend crash.

### Fixed — CI

- **`test_blender_uses_the_configured_timeout_and_reports_isolation` failed on
  ubuntu only.** It asserted the isolation label was `"none (unavailable)"`,
  which holds where bubblewrap is absent — but GitHub's Ubuntu runners ship
  bubblewrap, so the label was `bwrap`. The assertion now checks the invariant
  that matters: *the label must match what actually happened*.

### Tests

409 passing (was 402). New `tests/test_concurrency.py` (6) covers parallel image
generations, busy-server behaviour, slot release after a backend exception,
concurrent job-record writes, distinct output directories for same-named jobs, and
heartbeat contention.

## [0.6.3] — 2026-11-01

Security and execution hardening. The third external review found five P1 gaps
that v0.6.2's tests could not catch; all are fixed, plus the P2 items it listed.

### Fixed — SSRF, properly this time (P1)

- **DNS rebinding / TOCTOU.** v0.6.2 resolved a hostname to validate it, then
  handed the *hostname* to an HTTP client which resolved it again — an attacker
  could answer public first and private second. Connections are now **pinned to
  the validated IP** (`urllib3` with `server_hostname`/`assert_hostname`, so TLS
  verification still binds to the real hostname). The address that is checked is
  the address that is dialled.
- **Blocklist → allowlist.** `_blocked_reason` enumerated bad ranges, and
  `100.64.0.0/10` (carrier-grade NAT) is neither `is_private` nor `is_reserved`,
  so it slipped through. The rule is inverted: **an address must be `is_global`**.
- **Provider asset downloads are now guarded too.** This was a second, separate
  SSRF path: a provider or compromised generic worker could return
  `http://127.0.0.1:9200/` and forge3d would fetch it. Downloads now go through
  the same guard, stream to disk under `FORGE3D_MAX_DOWNLOAD_MB`, and honour an
  optional `FORGE3D_TRUSTED_DOWNLOAD_HOSTS` allowlist.
- **Proxy behaviour is declared, not silent.** A proxy resolves destinations
  itself, so pinning cannot apply. Proxied fetches are marked `proxied=True`, and
  `FORGE3D_ALLOW_PROXY_FETCH=false` refuses them.

### Fixed — uncertain submissions reach the caller (P1)

- **A 5xx on a submit is now ambiguous**, not a plain failure. "Created, then
  failed to answer" is exactly what a blind retry duplicates.
- **`uncertain` is a real job state.** `jobs.UNCERTAIN` is persisted, and
  `create_model` returns `{uncertain: true, status: "uncertain", idempotency_key}`
  with "Do NOT resubmit" guidance. It previously recorded `failed` and dropped the
  metadata, which is what invited the duplicate.
- **Callers can supply an idempotency key**, so a retried *request* dedupes at the
  provider — a fresh random key only protects against forge3d's own retries.

### Fixed — Blender limits (P1)

- **Blender now gets real resource limits.** `platform_support.run(limits=True)`
  applies `RLIMIT_CPU`, `RLIMIT_AS`, `RLIMIT_FSIZE`, `RLIMIT_NOFILE` and
  `RLIMIT_CORE` in the forked child. Previously it reported `isolation: rlimit`
  while applying nothing.
- **Blender uses `FORGE3D_CODE_TIMEOUT`**, not a hardcoded 600s.
- When limits genuinely cannot be applied (Windows), the label says so:
  `"none (resource limits unavailable on this platform)"`. A fallback named
  `rlimit` must not imply limits that were not applied.

### Fixed — CadQuery parity (P2)

- **`spec` is in the subprocess namespace**, matching in-process mode. A source
  file using the spec used to work in one mode and fail in the other.
- **Every required output is checked.** STEP succeeding while STL failed was
  reported as success with a path that did not exist.

### Fixed — P2

- **Heartbeat covers the whole pipeline.** It self-terminates when the job reaches
  a terminal state, so validation and rendering are covered — the window where a
  slow render let `recover_stale()` kill a healthy job.
- **Polling failures cancel the remote job**, like timeouts do.
- **Meshy cancels image jobs on the image endpoint** (it always used the text one).
- **Downloaded reference images are cleaned up**; they accumulated per generation.
- **`allowed_hosts`** no longer defaults to `["*"]` on a public bind.

### Documentation

- README no longer claims provider integrations do not exist, and now describes
  the rate limiter accurately (in-process token bucket, not a distributed quota)
  and states that **a bearer token is not a permission system**.
- `.env.example` documents that `FORGE3D_ALLOW_CODE_EXEC` gates three backends,
  and lists the new network variables.

### Tests

402 passing (was 377). New `tests/test_hardening_v3.py` (25) covers IP pinning,
rebinding fail-closed behaviour, five non-global ranges, provider-download SSRF,
redirect refusal on download, the trusted-host allowlist, 5xx-as-ambiguous,
uncertain state through `create_model`, caller-supplied keys, real rlimits, the
honest Blender label, CadQuery parity, heartbeat termination, Meshy cancel
routing, and reference-image cleanup.

## [0.6.2] — 2026-11-01

Security and core reliability, from an external review. Five P1 findings fixed,
plus four P2 items. This is the release the review asked for as "v0.6.2 — Security
and core reliability".

### Fixed — remote execution (P1)

- **The execution policy is now central.** `Backend.executes_user_code` marks the
  three code-running backends (`procedural`, `cadquery`, `blender`) and the
  registry refuses any of them when `FORGE3D_ALLOW_CODE_EXEC=false`. Before this,
  only the procedural backend checked — CadQuery executed in-process with no gate
  and no timeout, and Blender ran unsandboxed.
- **CadQuery honours `FORGE3D_EXEC_MODE`.** In `subprocess` mode it runs in a
  killable child with rlimits and `FORGE3D_SANDBOX` wrapping, exporting STEP and
  STL from the child.
- **Blender is wrapped in the same sandbox** as the procedural child, and reports
  which isolation ran.

### Fixed — SSRF and resource exhaustion (P1)

- New **`netguard`** module. Remote image URLs are refused unless: scheme is
  http/https; every resolved IP is public (loopback, private, link-local, reserved
  and multicast refused); **every redirect hop is revalidated**; the body streams
  under a byte ceiling; the declared type is an image; the bytes decode; and the
  pixel count is inside a budget.
- The image backend surfaces the refusal with the reason, and suggests a local
  path instead of silently reporting "no image".

### Fixed — duplicate paid generations (P1)

- Job-creation POSTs now carry an **`Idempotency-Key`**, are **not retried** after
  an ambiguous timeout or a 5xx, and raise `AmbiguousSubmission` carrying that key.
- The backend reports this as `status: uncertain` — never `failed`, because
  "failed" invites a retry that costs money.

### Fixed — provider selection and cancellation (P1)

- **`HostedBackend.available()`** now resolves the *selected* provider. A missing
  Meshy key with Tripo configured used to report "available" and then fail.
  `describe()` exposes `selected_provider` / `selected_available` / `selected_reason`.
- **A timed-out provider job is cancelled.** Previously forge3d returned "failed"
  while the remote job kept running and billing.

### Fixed — P2

- **Job heartbeat.** A long generation wrote nothing for minutes, so the next
  request's `recover_stale()` could kill a healthy job. `JobStore.heartbeat()`
  refreshes the record while the backend runs.
- **The job lock is process-wide.** It was per instance, and every tool call
  builds a new store — so it serialised nothing, despite the comment.
- **Provider downloads are size-capped** (`FORGE3D_MAX_DOWNLOAD_MB`, default 512)
  and a rejected download is removed rather than left half-written.
- **`allowed_hosts` no longer defaults to `["*"]`** on a public bind, which
  defeated the DNS-rebinding check it existed to provide. Set
  `FORGE3D_HTTP_ALLOWED_HOSTS` instead.

### Fixed — documentation

- `docs/security.md` claimed rate limiting was "not implemented"; it has been
  implemented since 0.3.0. It now also documents the central execution policy, the
  URL guard, idempotent submission, and that **bubblewrap's read-only root is an
  integrity control, not a confidentiality boundary**.
- `docs/architecture.md` said "5 interchangeable engines" (six).
- `docs/providers.md` documents idempotency and what `available()` means.

### Not done, deliberately

- **Asynchronous job API** (`submit_generation` / `get_job_result` / `cancel_job`
  with a worker) is v0.7.0. `create_model` still blocks. Splitting it is a
  restructure of the tool surface, not a patch.
- **Workflow engine** is v0.8.0 and belongs in the platform repo.
- **Live verification of the commercial adapters** needs real keys; `verified`
  stays `False` until someone runs `forge3d providers --check` for real.

### Tests

377 passing (was 345). New `tests/test_security_v2.py` (33) covers the execution
policy per backend, six SSRF refusals, redirect revalidation, both size caps, the
decompression-bomb guard, idempotency, selected-provider availability,
cancel-on-timeout, the heartbeat, the shared lock, and the download cap.

## [0.6.1] — 2026-11-01

Documentation and code audit. Five stale claims in the docs and four real code
defects, all fixed.

### Fixed — code

- **`forge3d providers --check <unknown>` crashed** with a raw `KeyError`
  traceback. It now reports the failure and the valid names, like every other
  bad-input path in the CLI.
- **Tripo progress was wrong at exactly 1%.** The guard `progress / 100 if
  progress > 1 else progress` turned a reported 1% into 100%. Progress is now
  always treated as a 0-100 percentage, clamped.
- **`FORGE3D_HOSTED_RETRIES` was silently ignored.** The adapters hardcoded
  `attempts=3`, so the documented setting did nothing. `request_with_retries`
  now resolves the count from the env var when none is passed.
- Dead `PREAMBLE` constant removed from the procedural backend.

### Fixed — documentation

- `README.md` said "five interchangeable geometry engines" (and headed the table
  "The five engines") while listing six.
- `docs/architecture.md` said "MCP: 16 tools" against an actual 21.
- `.env.example` had no provider variables at all — `FORGE3D_PROVIDER` and the
  three key variables were undocumented.
- `docs/platforms.md` support matrix was missing the `image` backend and did not
  mention that the `hosted` row covers Meshy/Tripo/Rodin keys.

### Verified

- All 34 modules import cleanly; every internal markdown link resolves; every
  `FORGE3D_*` variable named in the docs exists in code (the one exception,
  `FORGE3D_LUMA_KEY`, is a deliberate example of writing a new adapter).

### Tests

345 passing (was 342). Adds the retry-count regression and the unknown-provider
report.

## [0.6.0] — 2026-11-01

Provider adapters: real integrations for Meshy, Tripo and Rodin behind one
interface, without breaking the generic worker.

### Added

- **`forge3d.providers`** — a job-shaped provider contract
  (`submit` / `get_status` / `download` / `cancel` / `check` / `estimate`) with
  five normalised statuses. Unknown status words map to `running`, not `failed`:
  an unrecognised string is not evidence of failure.
- **Adapters**: `meshy`, `tripo`, `rodin`, plus `generic` (the original worker
  contract, unchanged). Each declares `verified` — only `generic` is `True`.
- **`list_providers`** MCP tool (21 tools) and **`forge3d providers [--check]`** —
  what is configured, what is verified, and a live authenticated probe on demand.
- `FORGE3D_PROVIDER` selects a provider; `FORGE3D_MESHY_KEY` / `_TRIPO_KEY` /
  `_RODIN_KEY` hold credentials; each adapter's base URL is overridable for
  regional endpoints and tests.
- `HostedBackend.estimate()` — credits and ETA from the selected provider before
  anything is spent.
- `docs/providers.md` — the interface, how to add one, and what is missing.

### Fixed

- **A synchronous worker response crashed.** `GenericWorkerProvider.submit()`
  referenced `SUCCEEDED` without importing it, so any worker that answered with an
  `asset_url` immediately — instead of a `job_id` — raised `NameError`. Lint found
  it; a test now covers that branch.

### Notes

The commercial adapters are written from public API documentation and are **not
verified against live accounts**. Their mapping logic is tested against the
response shapes those docs describe, and `check()` settles the rest with a real
request. `list_providers` reports the distinction rather than hiding it.

### Tests

342 passing (was 310). New `tests/test_providers.py` (32) covers request mapping
per adapter, status normalisation, application-level error codes, registry
selection, and the hosted backend driven end-to-end by a fake provider.

## [0.5.1] — 2026-11-01

Fixes an external review's P0 finding: the local/cloud guarantee was documented
but not enforced through every public interface.

### Fixed

- **`spec.mode` was unreachable from every tool.** `_spec()` did not pass it,
  `plan_model()` and `create_model()` did not accept it, and the CLI had no
  `--mode` flag. The field existed, the router honoured it, and no caller could
  set it. All three interfaces now expose it.
- **An explicitly named backend bypassed the mode check.** `backends.run()` only
  consulted `resolve_auto()` when the backend was `"auto"`, so
  `backend="hosted", mode="local"` still made a billable call. Mode is now
  enforced at the single point every generation passes through, and the refusal
  explains itself.
- Server module docstring said "sixteen tools" while the surface had twenty.

### Tests

299 passing (was 291). New `tests/test_mode.py` covers the violation matrix, the
MCP tools, and the CLI flag.

## [0.5.0] — 2026-11-01

Parametric surfaces: 15 shape families defined by equations, so an agent can make
"anything" by naming a formula instead of writing vertex loops.

### Added

- **`forge3d.geometry.surfaces`** — a catalogue of equation-driven shapes, each
  with its formula, parameter documentation and a `closed` flag:

  **Solids** (watertight, printable): `supershape` (Gielis superformula),
  `spherical_harmonic`, `superellipsoid`, `torus_knot` (p,q), `lissajous`,
  `spring`, `seashell`, `involute_gear` (real meshing tooth profile),
  `twisted_prism`, `lathe` (solid of revolution from a profile), `bumpy_sphere`.

  **Open surfaces** (visual only, honestly marked): `mobius`, `helicoid`,
  `catenoid`. **Fractal**: `menger_sponge` (multi-body).

- **`create_shape`** MCP tool — build any family, export to glb/stl/obj/ply/off/
  gltf/dae, validate, preview, and optionally wrap in a viewer page.
- **`list_shapes`** MCP tool — returns the catalogue with equations and defaults,
  so an agent can choose a family rather than guess parameter names.
- `docs/surfaces.md` — every equation written out, with parameter tables and a
  resolution/face-count guide.

### Fixed

- **Caps produced non-watertight "solids".** Pole rings that collapse to a point
  left zero-area triangles after `process=True` deleted them, so eleven shapes
  claimed to be closed and leaked. A single ring-based primitive with explicit
  apex/flat caps and a degenerate-face filter replaced four bespoke builders;
  every closed shape is now watertight with consistent winding, asserted per shape
  by the test suite.
- **Tube caps were wound inconsistently**, leaving `spring` and `seashell`
  inside-out at the ends.

### Tests

291 passing (was 224). New `tests/test_surfaces.py` (67) iterates the whole
catalogue and asserts, per shape, that it builds, is finite, is deterministic,
and — when it claims to be closed — is watertight, consistently wound, and
positive-volume.

## [0.4.0] — 2026-11-01

Response to an external review of the repo (a ChatGPT transcript): procedural
geometry generators, a multi-model scene viewer, and a local/cloud safety rule.
The review's two biggest gaps — no planet generator, no scene editor — were also
exactly what its own Mars reference scene needed.

### Added

- **`forge3d.geometry.planets`** — deterministic procedural planets:
  - noise sampled in **3D on the unit sphere**, so the surface has no UV seam;
  - analytic **craters** with a bowl *and* a raised rim (noise alone reads as dimples);
  - optional **great-circle canyon** with ridged walls;
  - **spherical UVs** with baked **albedo / normal / metallic-roughness** maps
    generated from the same fields the geometry uses, so colour and silhouette agree.
  - everything seeded: same params, byte-identical output.
- **`create_planet`** MCP tool (18 tools total) and **`generate_scene`** for
  multi-body scenes.
- **`make_scene_viewer`** — composes several GLBs into one self-contained
  Three.js page with a starfield, a shared sun, orbit controls and snapshots.
  The single-model viewer could not express the four-planet reference scene.
- **`ModelSpec.mode`** (`auto` / `local` / `cloud`). `local` never routes to a
  paid provider and `cloud` never routes to a local engine. Silently upgrading a
  user into a billable API call is not a feature.
- `docs/geometry.md` — parameters, the Mars recipe, size budget, and what the
  generator deliberately does not do.

### Fixed

- **Canyon displacement scaled by radius instead of depth**, producing a
  displacement larger than the planet itself (relief range -1.82 where it should
  be -0.07). Caught by asserting the relief range stays inside the radius.
- **`roughnessTexture` was silently dropped on GLB export.** glTF packs
  roughness and metallic into one map (`G`/`B`); the standalone image was written
  but never referenced, so the material looked flat in the viewer.
- **The `purpose == "web"` routing branch bypassed `spec.mode`**, so a
  `mode="local"` request could still reach a hosted provider.

### Tests

224 passing (was 198). New `tests/test_planets.py` (26) covers determinism,
seam-free UVs, crater/canyon effects, PBR round-trip, scene composition, title
escaping, and the local/cloud routing guarantee.

## [0.3.0] — 2026-11-01

Secure execution, real image-to-3D, and production reliability. Also fixes the
two CI failures that the v0.2.1 release shipped with.

### Fixed (CI)

- **Ubuntu jobs failed:** the CPU rlimit fires as `SIGXCPU` (-24) *before* the
  parent's wall-clock timeout on a fast runner, so the failure fell through to a
  generic "exit -24" message and the test's assertion on "killed" failed. Return
  codes are now decoded to signal names, and both paths say what happened.
- **Windows jobs failed:** the parent decoded child output as UTF-8, but the
  child still *emitted* cp1252, so printing a Devanagari string raised
  UnicodeEncodeError. Children now get `PYTHONIOENCODING=utf-8` and `PYTHONUTF8=1`.

### Secure execution

- **Environment scrubbing.** Child processes no longer inherit the parent's
  environment. Anything matching `KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|
  PRIVATE|SESSION|COOKIE` is dropped, so `FORGE3D_HOSTED_KEY` and cloud
  credentials are unreachable from agent-written code.
- **`FORGE3D_SANDBOX`** — `auto` (default) uses **bubblewrap** when present:
  read-only root, private `/tmp`, no network, own PID namespace, write access only
  to the work directory. `unshare` is opt-in because it needs capabilities most
  containers withhold. The job metadata records the isolation that actually ran
  (`bwrap` / `unshare-net` / `rlimit`), and `doctor` self-tests the wrapper instead
  of assuming it works.
- **More rlimits:** `RLIMIT_FSIZE` (512 MiB), `RLIMIT_NOFILE` (256),
  `RLIMIT_CORE` (0), on top of CPU and optional address space.
- **A lesson worth recording:** the first scrub used a fixed allowlist and broke
  `pip install --user` installs by dropping `PYTHONUSERBASE` — the child could no
  longer import forge3d. The policy is now pattern-based with an explicit deny
  list, and a test asserts secrets are gone *and* the interpreter still works.

### Real image-to-3D

- **New `image` backend** — geometry derived from pixels, deterministic, no GPU:
  - `relief`: luminance → height on a solid base (plaques, lithophanes, height maps)
  - `silhouette`: alpha/luminance → extruded profile with holes preserved
  - `auto`: transparent background → silhouette, else relief
- Output is watertight with consistent winding; the silhouette test asserts the
  exact analytic volume of a ring ($$1-(14/40)^2$$ of the disc) to within 4%.
- **Budget-aware resolution:** a relief costs $$4(g-1)^2+8(g-1)$$ triangles, and
  the grid is shrunk to fit `poly_budget` before generating rather than decimated
  afterwards. A 512 grid is ~1.05M triangles and was a genuine production hazard.
- `networkx` added as a dependency: `trimesh.repair.fix_winding` needs it, so
  `repair_model` would have raised ModuleNotFoundError on a broken mesh.

### Production reliability

- **`GET /health`** — unauthenticated, reports version, uptime, exec mode, the
  sandbox in force, and job counts. Never a token or key.
- **Concurrency limiting** — `FORGE3D_MAX_CONCURRENT` (default 2) with a bounded
  queue (`FORGE3D_QUEUE_WAIT`, default 30 s), then an explicit "server busy".
  Slots are released in `finally`; a failed build cannot leave the server stuck.
- **Rate limiting** — `FORGE3D_RATE_LIMIT` per token/IP, `429` with `Retry-After`.
- **Retries** — hosted calls back off exponentially with jitter on 5xx and
  connection errors, never on 4xx.
- **Structured logs** — `FORGE3D_LOG_JSON=1` emits one JSON line per tool call
  (via an MCP middleware, so stdio clients are covered) and per HTTP request.
- New docs: `docs/image-to-3d.md`, `docs/reliability.md`.

### Tests

198 passing (was 162). New suites: `test_image_backend.py` (20) and
`test_reliability.py` (16).

## [0.2.1] — 2026-11-01

Response to an external security and reliability review. Four of the five
findings were fixed in code rather than merely documented.

### Security

- **The HTTP transport bound `0.0.0.0` with no authentication.** Anyone who could
  reach the port could call every tool, including arbitrary model code. It now
  binds `127.0.0.1` by default, refuses a public bind without `FORGE3D_HTTP_TOKEN`
  (exit code 2 with an explanation), and requires
  `Authorization: Bearer <token>` compared with `hmac.compare_digest`. `/health`
  stays open for probes. `--allow-unauthenticated` is the explicit escape hatch.
- **HTTP mode now forces `subprocess` exec mode**, since a network caller is not
  assumed trustworthy.
- `docs/security.md` states the threat model and, just as importantly, what is
  *not* protected: no TLS, no rate limiting, no per-user identity, and subprocess
  isolation is a reliability boundary rather than a security one.

### Added

- **`FORGE3D_EXEC_MODE`** — `inprocess` (fast, no isolation), `subprocess`
  (killable child with rlimits), or `auto` (inprocess for stdio, subprocess for
  HTTP). New `sandbox_runner` module implements the child: `RLIMIT_CPU`,
  optional `RLIMIT_AS` via `FORGE3D_MEM_LIMIT_MB`, `RLIMIT_CORE=0`, and output
  trusted only as files on disk.
- **Real cancellation.** In subprocess mode a timed-out build is killed by the
  parent, answering the review's central objection to the thread-based timeout.
- `examples/hosted_worker.py` — a stdlib-only reference worker implementing the
  hosted contract, so the text-to-3D path is testable end to end and one real
  provider integration is a single function away.
- `forge3d[http]` extra (uvicorn).

### Fixed

- **Concurrent generations of the same model name overwrote each other.** Output
  now goes to `models/<name>/<job-id>/`, and the full path is returned.
- **Job records were written non-atomically**, and a process that died
  mid-generation left a job stuck in `running` forever. Writes are now atomic and
  guarded by a lock; `recover_stale()` marks orphaned jobs as `interrupted` at the
  start of each generation.
- Starlette middleware must be passed as `(cls, args, kwargs)` triples — the first
  implementation passed bare callables and failed at app construction. Caught by
  the live-server test.

### Tests

162 passing (was 135). New `tests/test_security.py` covers the bind policy, the
bearer middleware, a **live uvicorn server** rejecting unauthenticated requests,
runaway code actually being killed, job isolation under concurrency, and stale-job
recovery.

## [0.2.0] — 2026-11-01

Cross-platform hardening and a bug audit of every module. Seven real defects
fixed, each with a regression test in `tests/test_regressions.py`.

### Fixed (summary)

See the sections below for detail.

### Fixed

- **Procedural backend failed in a worker thread.** The code timeout used
  `signal.alarm`, which does not exist on Windows and raises `ValueError: signal
  only works in main thread` elsewhere — and MCP servers execute synchronous
  tools in a threadpool, so the default backend was broken in the environment it
  was built for. Timeouts are now thread-based (`platform_support.safe_timeout`).
- **`.gltf` export was impossible.** trimesh returns a dict of
  `filename -> payload` for multi-file formats, and that dict was passed to
  `write_bytes`, raising `TypeError: memoryview: a bytes-like object is required`.
  Sidecar buffers are now written next to the main file.
- **HTML/script injection through a model name.** A title containing `</script>`
  terminated the viewer's script block early — a genuine XSS vector when the name
  comes from user input. Titles are HTML-escaped and the inline JSON is
  unicode-escaped.
- **`embed=False` produced a broken page.** The generated HTML linked a relative
  mesh path that was never written. The mesh is now copied beside the page.
- **Non-Latin model names collapsed to `model`.** `[^a-zA-Z0-9]` stripping turned
  "कुर्सी" and "椅子" into "model", inviting silent collisions. Unicode letters,
  digits and combining marks (matras) are preserved.
- **Windows-illegal filenames were not avoided.** `con`, `prn`, `aux`, `nul`,
  `com1`–`com9`, `lpt1`–`lpt9` cannot be file or directory names on Windows;
  they are now suffixed.
- **Subprocess output was decoded with the platform default encoding.**
  `text=True` without `encoding=` uses cp1252 on Windows, so any non-ASCII
  character in a tool's error message raised `UnicodeDecodeError`.
- **`.dae` export raised a raw `ImportError`** instead of naming the missing
  optional dependency and the alternatives.
- **`materials` and `seed` were unreachable** from `create_model`, though both
  existed on `ModelSpec`.
- **OpenSCAD source detection required the `module` keyword**, so a plain
  `difference() { ... }` file was routed to the wrong backend.
- **`body_count` crashed without scipy**, taking the whole inspection with it.

### Added

- `platform_support` module: per-OS binary discovery (including app bundles on
  macOS and versioned installs on Windows), UTF-8 subprocess wrapper with a hard
  timeout, `CREATE_NO_WINDOW` on Windows, atomic file writes, and thread-safe
  timeouts.
- **`doctor`** — new CLI command and MCP tool. Reports OS, Python, CPU, every
  engine's availability with its resolved path, optional packages, workdir
  writability, and copy-pasteable install commands for the current OS. Reports
  whether an env var is set, never its value.
- `FORGE3D_OPENSCAD`, `FORGE3D_BLENDER` and `FORGE3D_THREE_URL` environment
  overrides.
- Viewer pages now explain a blocked three.js CDN instead of showing a blank
  canvas, and can be pointed at a local three.js mirror for air-gapped use.
- `Dockerfile` (non-root, healthcheck, `/work` volume) and `.dockerignore`.
- `.gitattributes` normalising line endings across platforms.
- CI matrix: Linux, macOS and Windows × Python 3.10 and 3.12, an engine job that
  installs OpenSCAD, and a wheel job that verifies the viewer assets ship inside
  the package.
- `docs/platforms.md` — the support matrix, including what does *not* work on
  each platform and why.
- `tests/test_platform.py` and `tests/test_regressions.py` (68 new tests).

### Changed

- Viewer docs corrected: the *model* is embedded and needs no server, but
  three.js still loads from a CDN by default. Air-gapped operation is supported
  and now documented as configuration rather than a default.
- `safe_timeout` documents its real limitation: Python cannot kill a thread, so
  a timed-out build is abandoned, not stopped. Containment needs a process
  boundary.

## [0.1.0] — 2026-11-01

First public release.

### Added

- **MCP server** (`forge3d-mcp`) with 13 tools over stdio or streamable HTTP:
  `list_backends`, `plan_model`, `create_model`, `get_job`, `list_jobs`,
  `inspect_model`, `validate_model`, `repair_model`, `convert_model`,
  `render_model`, `make_viewer`, `model_card`, `checklist`, `create_handoff`,
  `review_model`.
- **Five geometry engines** behind one interface: `procedural` (trimesh),
  `openscad`, `blender`, `cadquery`, `hosted` (text-to-3D adapter), with a
  data-driven `auto` routing table.
- **Profile-based validation** for `print`, `web`, `game`, `cad` and `any`.
  Every failing check carries a fix hint; severities separate blockers from
  judgement calls.
- **Repair**: merge, drop degenerate/duplicate faces, re-orient normals, fill
  holes, optional quadric decimation.
- **CPU preview renders** (matplotlib, no GPU) so agents can look at what they
  built.
- **Three.js viewer** in two forms: a single self-contained HTML page with the
  GLB embedded as a data URI, and a `<forge3d-viewer>` custom element for
  embedding in an existing app.
- **Model cards** — ~300-token summaries so geometry never enters a context
  window.
- **Multi-agent handoff** packets (JSON + Markdown) with named owners, open
  questions and checklists per delivery target.
- **Durable job records** for slow generations.
- **CLI** mirroring every capability without an agent.
- Examples: parametric chair (trimesh), pipe bracket (OpenSCAD), bevelled gear
  (bpy), machined plate with STEP export (CadQuery).
- Agent skill (`skill/SKILL.md`) plus references for backends, checklists,
  Three.js integration and prompt writing.

### Known limitations

- Local engines produce geometry, not painted PBR materials. Route to a hosted
  service for textured output.
- The hosted adapter speaks one documented contract; provider APIs differ and
  require a thin worker in front of them.
- No automatic rigging or weight painting.
- Preview renders are review-quality, not beauty shots.
