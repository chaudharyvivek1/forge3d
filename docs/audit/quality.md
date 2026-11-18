# D. Engineering quality

Measured on Linux/py3.12, commit `f6fe6b4` plus the v0.7.0 changes, with
`pip install -e ".[dev,render,http]"`.

## 1. Test suite

| Metric | Value |
|---|---|
| Tests collected | 519 (514 passed, 5 skipped) |
| Skipped | 5 — OpenSCAD/Blender/CadQuery binaries absent here; CI runs them |
| Wall time | 2 min 53 s (4 min 40 s with coverage instrumentation) |
| Statement coverage | **82 %** of `src/forge3d` (4,101 statements, 744 missed) |
| Test files | 24 |
| Baseline before v0.7.0 | 459 passed, 5 skipped, ~82 % |

The suite is unusually good for a project this size because it tests
*behavioural contracts*, not lines: that every code backend declares that it
executes user code, that the tool list is exactly what is documented, that a
failed job is not retried, that an `uncertain` submission is not reported as
failed, that a public bind without a token exits.

### Where the coverage is thin, and whether it matters

| Module | Cover | Judgement |
|---|---:|---|
| `sandbox_runner.py` | 0 % | Misleading: it runs as a child process, so coverage cannot see it. Its behaviour is covered through its parent. Still, it is the *isolation* code, so it deserves a direct harness (open issue). |
| `cadquery_backend.py` | 33 % | Package not installed here. CI does not install it either — **a real gap**: the STEP path has never run in CI. |
| `openscad.py` | 37 % | CI installs OpenSCAD and runs `-k openscad`; acceptable. |
| `cli.py` | 54 % | The CLI duplicates pipeline logic (see A2). Smoke-tested in CI, not unit-tested. |
| `netguard.py` | 69 % | The pinned-connection path needs the network; the *policy* functions are fully covered. |
| `geometry/*` | 99 % | Excellent — pure functions, exhaustively tested. |
| `validate.py`, `spec.py`, `auth.py`, `jobs.py`, `http_server.py` | 92–98 % | Strong. |

## 2. Code quality

**Strengths**

- One interface per layer (`Backend`, `GenerationProvider`, `Check`), so adding
  an engine is a new file, not an edit to a switch statement.
- Every public function's docstring explains *why*, usually by naming the bug it
  prevents. This is the rarest quality in the repository and the most valuable:
  `netguard`'s module docstring is a short, accurate threat model.
- Errors are data: `ok: false` + `hint`. No traceback reaches an agent.
- Narrow, justified lint configuration (`select = [E,F,W,I,UP,B,SIM,C4]`) with
  per-file ignores explained in a comment.
- Consistent `from __future__ import annotations`, `pathlib` everywhere, no
  global mutable state except the deliberate settings singleton and the job
  heartbeat registry.

**Weaknesses**

- `server.py` is 1,200 lines and holds the tool surface, the path policy, the
  concurrency policy and the pipeline. It works and is well-commented, but it is
  the one file where a change has a large blast radius. Splitting the path
  policy (`_need`/`_safe_out`) into a `paths.py` would be cheap and is
  recommended.
- Duplication between CLI and server pipeline (A2), and between
  `context.model_card` and `handoff` summaries (A1).
- A few `except Exception` blocks swallow detail (`previews = {}`). Correct for
  an agent-facing surface, but they should log at debug level, and some do not.
- No type checking in CI. The code is fully annotated; running `mypy --strict`
  would surface real errors and is the single highest-value CI addition.

## 3. Performance

No benchmark suite exists, so **no performance claim in this audit is measured**;
what follows is what the code does, not how fast it is.

| Concern | Mechanism | Verified |
|---|---|---|
| CPU contention | `BoundedSemaphore`, default 2, bounded wait (`FORGE3D_QUEUE_WAIT`) | yes |
| Memory | `RLIMIT_AS` in subprocess mode (off by default — see M2) | yes |
| Large payloads | streamed fetch with a byte cap; 40 Mpx image cap | yes |
| Mesh size | face budgets per profile in `validate` | yes |
| Repeated work | no cache at all | yes — and that is a fair criticism |

**The missing cache is the biggest performance gap.** The same spec, generated
twice, is generated twice. A content-addressed cache keyed on
`(spec, backend, source)` would make agent iteration dramatically cheaper, and
the job store already provides the identity (`idempotency_key`). It was left out
because a wrong cache is worse than no cache (stale geometry silently returned as
new). It belongs in v0.9 with an explicit invalidation rule and a `force`
argument.

## 4. Maintainability

- Changelog is genuinely useful: 40 KB, organised by version, and it records
  *mistakes* ("v0.2.0 bound 0.0.0.0 with no auth") rather than only features.
  This is why the audit could trust the code's own history.
- Docs are 11 pages and mostly accurate; the inaccuracies found are listed in
  `features.md` §7 and have been fixed.
- Release process is real: wheel built, installed in a clean venv, viewer assets
  asserted present, `twine check`, PyPI trusted publishing on a `v*` tag.
- Bus factor is 1 (single author). Nothing in the repo mitigates that except the
  quality of the docstrings.

## 5. Scalability

The design scales *up* (more engines, more formats, more tools) easily, and
scales *out* (more machines) not at all: job state is files in one directory, the
concurrency limit is per process, and the rate limiter is per process. That is
the right trade for the current stage. The audit explicitly does **not**
recommend Redis/Celery: there is no measured need, and the file-backed store has
survived concurrent writers because it was written for them (atomic replace,
tolerant reads, a shared lock).

The one scalability finding worth acting on: **a job cannot outlive its HTTP
request**. `create_model` blocks until the model is done. For a 5-minute hosted
generation behind a 60-second client timeout, the work is lost to the client even
though it completes on the server. A submit/poll split already exists in the data
model (`get_job`), so the fix is a small `async_create_model` that returns a job
id immediately and runs the pipeline on a worker thread. Recommended for v0.8.

## 6. Documentation

| Area | State |
|---|---|
| Install / quick start | accurate, one-command demo, honest about the PyPI gap |
| Engines and their requirements | accurate; `doctor` is the source of truth |
| Security limits | unusually honest — a "what is still not protected" section |
| API / MCP usage | good; 22 tools, each documented in its own docstring |
| Deployment | thin: Dockerfile exists, no compose/k8s/proxy example |
| Contribution guide | exists, brief |
| Troubleshooting | scattered across `docs/`, not centralised |
| **This audit** | new: architecture, features, security, quality, issues, roadmap, ratings |

## 7. Summary

The engineering quality is well above the norm for a 0.6 project: real tests, real
CI, real threat modelling, and prose that explains the reasoning. The gaps are the
ones that come from a single maintainer working breadth-first — a 1,200-line
`server.py`, a duplicated CLI pipeline, no type checking, no benchmarks, no cache,
and one isolation module that no test can see. None of them are structural.
