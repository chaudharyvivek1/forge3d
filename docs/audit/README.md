# forge3d — repository audit, v0.6.7 → v0.7.0

**Audited commit:** `f6fe6b4` (`main`, version 0.6.7)
**Audit date:** 2026-11-18
**Method:** full read of `src/forge3d` (8,205 lines, 30 modules), `tests/` (21 files),
`docs/` (11 pages), CI workflows and packaging metadata; the test suite was run on
Linux/py3.12 with `[dev,render,http]` installed; coverage measured with
`pytest-cov`; every claim below is marked **verified** (I ran it or read the code
that does it) or **assumed** (reasoned, not executed). No hosted provider was
called: there are no live API credentials in this environment, so provider
behaviour is verified only against mocks.

This folder is the audit deliverable set:

| # | Document | Answers |
|---|---|---|
| A | [architecture.md](architecture.md) | what the system is, how data and execution flow |
| B | [features.md](features.md) | what is implemented, partial, missing, or unverified |
| C | [security.md](security.md) | vulnerabilities by severity and their remediation |
| D | [quality.md](quality.md) | code, tests, performance, maintainability, docs |
| E | [issues.md](issues.md) | the prioritised issue list with files and fixes |
| F | [roadmap.md](roadmap.md) | v0.7 → v2.0, dependency-ordered |
| G | [rating.md](rating.md) | per-dimension ratings and the evidence behind them |

## Headline

forge3d is **not** an early prototype. It is a 0.6.x codebase with 514 passing
tests, 82 % statement coverage, a six-engine geometry layer, a working MCP
surface, and a security posture that is unusually deliberate for a project of
its age — SSRF hardening with DNS-rebinding pinning, an explicit execution
policy, a documented write boundary, and a changelog that admits its own past
mistakes. The audit found no critical vulnerability.

What it did **not** have, and what v0.7.0 adds:

1. **No authorization.** One shared bearer token authenticated every caller and
   granted every caller everything, including reading each other's models and
   running arbitrary Python on the host. → `auth.py`: principals, four scopes,
   per-tenant work directories, enforced at the ASGI layer, the MCP tool layer
   and the backend choke point.
2. **No way to stop a job.** A generation could only be abandoned by killing the
   server, which left the record `running` forever. → `cancel_job` plus durable,
   cooperative cancellation between pipeline stages.
3. **No repair evidence.** `repair_model` returned a list of verbs. It could not
   tell you whether the model was broken, whether it is fixed now, or whether
   the repair moved the part's dimensions. → `repair_report` with before/after
   validation and measured bounding-box drift, and a `review` verdict when the
   geometry changed size.

Everything in this audit is measured against the code, not the README. Where the
README was wrong, the README is now corrected — see [features.md](features.md).
