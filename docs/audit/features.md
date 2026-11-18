# B. Feature verification

Every row was checked against the code, not the README. **Verified** means the
code path exists *and* the test suite exercises it on this machine (514 passed,
5 skipped). **Partial** means it works but with a stated limit. **Unverified**
means the code exists and is unit-tested against mocks, but cannot be called
truthfully without credentials or a binary this environment does not have.

## 1. Geometry engines

| Engine | Status | Evidence | Limit |
|---|---|---|---|
| Procedural (`exec` of `build()`) | verified | `backends/procedural.py`, executed in subprocess or in-process per `FORGE3D_EXEC_MODE` | needs `exec` scope + `FORGE3D_ALLOW_CODE_EXEC` |
| Image → geometry | verified | `image_backend.py`: height-map relief, lithophane, depth from luminance | single image, bounded pixels (40 Mpx) and bytes (25 MiB) |
| OpenSCAD | **partial** — code verified, binary absent here | `openscad.py` writes a `.scad`, shells out, validates output | CI installs OpenSCAD and runs `-k openscad`; locally 5 tests skip |
| Blender | **partial** — code verified, binary absent here | `blender.py` headless `-b -P`, scene and material handling | same: skip-marked without the binary |
| CadQuery | **partial** — code verified, package absent here | `cadquery_backend.py`, STEP export, solid validation | 33 % coverage: the B-rep paths need the package |
| Hosted (Meshy/Tripo/Rodin/generic) | **unverified** — mock-tested only | `providers/*.py`, `backends/hosted.py`, `tests/test_providers.py` | no live API keys were available. Do not claim these work until someone runs `list_providers(check=true)` with real keys |

Routing (`resolve_auto`) is data, not a prompt, and is unit-tested: `mode=local`
never returns a paid provider, `mode=cloud` never returns a local engine, and an
explicit `backend=` cannot walk past the mode (`mode_violation`). **Verified.**

## 2. Quality layer

| Capability | Status | Notes |
|---|---|---|
| Profile validation (print/web/game/cad/any) | verified | `validate.py`, every failing check carries `severity` + `hint` |
| Watertight / non-manifold / degenerate / winding / face-budget checks | verified | `validate.py`, 96 % covered |
| Dimension check against the spec | verified | `scale_to_spec`, `check_face_areas` |
| Self-intersection detection | **missing** | trimesh can do it, but it is O(n²) and was left out deliberately; not claimed anywhere |
| Repair (merge, drop, fill, re-orient, decimate) | verified | `repair.py` |
| **Structured repair report** | **new in 0.7.0** | `repair_report()`: before/after validation, actions, bounding-box drift, verdict (`repaired`/`clean`/`incomplete`/`review`) |
| Original preserved on repair | verified | `repair_model` always writes a new file (`_avoid_overwrite`) |
| Repair that changes dimensions is flagged | **new in 0.7.0** | drift > 0.5 mm ⇒ verdict `review`, and the report says the original is the safer artefact |

## 3. Export and interoperability

`meshio.WRITABLE` is the truth: **STL, OBJ, PLY, OFF, GLB, glTF, DAE.**
`READABLE` adds 3MF, USD, USDZ, FBX.

| Format | Write | Read | Note |
|---|---|---|---|
| STL | yes | yes | print default |
| OBJ | yes | yes | text |
| PLY | yes | yes | |
| OFF | yes | yes | |
| GLB | yes | yes | web/game default, single file |
| glTF | yes | yes | writes `.bin` sidecars |
| DAE | yes | yes | needs `pycollada`; the error names it |
| **3MF** | **no** | yes | trimesh has no reliable 3MF *writer*. Not advertised. Roadmap item. |
| **STEP** | only via the CadQuery backend | no | a mesh is not a B-rep; `convert_model` refuses and says why |
| FBX/USD/USDZ | no | yes (if trimesh extras present) | not advertised |

This matches what the README claims. No engine is advertised as supporting a
format it does not: `convert_model` checks `WRITABLE` and raises a `MeshError`
naming the supported set.

## 4. Agent surface (MCP)

22 tools after v0.7.0 (21 before, `cancel_job` added). Every tool returns a small
JSON dict with `ok` and, on failure, a `hint`. No tool returns geometry.
**Verified** by `tests/test_mcp_protocol.py`, which asserts the exact tool set and
that each tool has a description longer than 30 characters.

| Group | Tools |
|---|---|
| Plan | `plan_model` |
| Build | `create_model`, `create_shape`, `create_planet`, `list_shapes`, `list_backends` |
| Inspect | `inspect_model`, `model_card`, `validate_model`, `review_model` |
| Fix | `repair_model` |
| Present | `render_model`, `make_viewer`, `make_scene_viewer` |
| Jobs | `get_job`, `list_jobs`, **`cancel_job`** |
| Hosted | `list_providers` |
| Handoff | `create_handoff`, `checklist` |
| Ops | `doctor` |

Tool descriptions are honest about cost: `create_model` documents which backend
executes code, `cancel_job` documents that cancellation is cooperative.

## 5. Security features (see C for findings)

| Control | Status |
|---|---|
| Loopback-by-default HTTP, refusal to bind publicly without a credential | verified |
| Bearer token, constant-time comparison | verified |
| **API keys with scopes and identity** | **new in 0.7.0**, verified end to end over real HTTP |
| **Per-tenant work directories** | **new in 0.7.0**, verified: one key cannot read another's model |
| **`exec` scope gating code-running backends** | **new in 0.7.0** |
| Output path confinement (`_safe_out`) + symlink resolution | verified |
| SSRF guard with DNS-rebinding pinning, size caps, content-type checks | verified (69 % covered: the pinned-connection path needs the network) |
| Execution policy centralised across all code backends | verified |
| Rate limiting (token bucket per caller) | verified |
| `/health` without auth, reporting the isolation actually in force | verified |
| Structured JSON logs, one line per tool call and HTTP request | verified |
| Secret redaction in `doctor` (reports *whether* a var is set, never its value) | verified |

## 6. Job management

| Capability | Status |
|---|---|
| Durable job records (JSON, atomic writes) | verified |
| Statuses incl. `uncertain` for ambiguous hosted submissions | verified |
| Crash recovery (`recover_stale`) | verified |
| Heartbeat so a long job is not mistaken for a dead one | verified |
| **Cancellation** | **new in 0.7.0** — durable flag, checked between pipeline stages, `cancel_job` tool |
| Retry policy | **missing** — retrying is the caller's decision, and `uncertain` exists to make that decision safe |
| Job deduplication | partial: `idempotency_key` on hosted submission; local jobs are not deduplicated |
| Queue / worker pool / backpressure | **missing by design** — a bounded semaphore is the backpressure; see architecture §5 |

## 7. Claims the README made that the code did not keep

The 0.6.x README was already careful, and the changelog records several earlier
overclaims being corrected. Two remained, both now fixed:

1. **"HTTP mode is authenticated."** True, and it implied more than it delivered:
   one token meant every caller was the same person. Now the README states the
   difference between the single token (owner) and keyed principals, and
   `docs/security.md` no longer defers per-user auth to a reverse proxy as the
   *only* answer.
2. **"`repair_model` tells you what changed."** It told you what it *did*, not
   whether it worked or whether the part's size moved. Both are now in the
   returned `repair_report`.
