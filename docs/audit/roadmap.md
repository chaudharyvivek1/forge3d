# F. Version roadmap, v0.7 → v2.0

Dependency-ordered: an item appears in the release that needs it, and nothing is
scheduled before its prerequisite. Each release states what "done" means, because
"shipped" and "works" are different claims.

The project's own rule stands: **do not add infrastructure without a demonstrated
need.** Redis, Celery, BullMQ and a message bus are not on this roadmap, because
no measurement in this audit shows the file-backed store failing. If a future
audit shows the job store losing writes under multi-process load, that is the
moment to revisit it — with the measurement in the issue.

---

## v0.7.0 — Identity, ownership, and evidence  ← **this release**

| Item | State |
|---|---|
| Principals, API keys, four scopes (`read`/`write`/`exec`/`admin`) | done |
| Per-tenant work directories when more than one key exists | done |
| Ownership check on reads; `exec` scope on code backends | done |
| Durable, cooperative job cancellation + `cancel_job` tool | done |
| `repair_report`: before/after validation, dimension drift, verdict | done |
| Docs: this audit, plus README/security updates | done |

**Done means:** the suite is green (519 tests), the new controls are tested end to
end over real HTTP, and the legacy single-token deployment still works unchanged.

---

## v0.8 — Asynchronous jobs and hardening

Depends on: nothing from outside v0.7.0.

| Item | Why now |
|---|---|
| `async_create_model` returning a job id immediately (ISS-04) | the biggest reliability gap: work completed server-side but lost to a client timeout |
| Force `subprocess` execution for authenticated callers (ISS-06) | authorization exists now, so "is this caller trusted?" is answerable |
| Default `FORGE3D_MEM_LIMIT_MB` to a finite value in subprocess mode (M2) | a memory bomb currently takes every tenant down |
| Work-dir and job-file permissions `0700`/`0600` (ISS-14) | tenancy is only as strong as the directory's mode |
| Direct tests for `sandbox_runner` (ISS-07) | the isolation code is the least tested code |
| CadQuery/STEP leg in CI (ISS-05) | the CAD path has never run in CI |

**Done means:** a 10-minute hosted generation survives a client disconnect; a
runaway payload is killed and the job is marked `failed`, not `running`; a STEP
file is produced in CI.

## v0.9 — Geometry depth and caching

Depends on: v0.8's async jobs (a cache is only useful if a second request can hit
it).

| Item | Why |
|---|---|
| Content-addressed generation cache with `force` (ISS-11) | agent iteration currently re-generates everything |
| Per-object ACL / shared projects (ISS-13) | the first real multi-user need: "show this to my teammate" |
| 3MF export, or an explicit "not supported" in the docs (ISS-12) | printing users ask for it |
| Self-intersection detection behind a flag (ISS-18) | quality reports become actionable for 3D printing |
| Benchmarks in CI as an artifact (ISS-15) | no performance claim can be made until this exists |
| `server.py` split into `paths.py` + `pipeline.py` (ISS-09) | the blast radius of every future change |

**Done means:** a repeated spec is served from cache in < 1 s with a `cached: true`
flag; two keys can share one project explicitly; a measured benchmark table is
committed.

## v1.0 — Production-ready

Depends on: v0.8 (async) and v0.9 (stability).

| Item | Why |
|---|---|
| Frozen MCP tool contract + deprecation policy | agents break when a schema changes silently |
| Deployment reference: compose + reverse proxy + TLS + per-key limits (ISS-16) | "how do I run this" must have one answer |
| Observability: `/metrics` (Prometheus text), request ids in logs | you cannot operate what you cannot measure |
| `mypy` in CI (ISS-08), `pip-audit` (ISS-19) | type errors and CVEs should fail the build, not the user |
| Security verification pass against this audit's C-list | prove the remediations, do not assume them |
| Docs: troubleshooting, migration guide from 0.6.x | the upgrade path is a feature |

**Done means:** a third party can deploy, monitor, upgrade and roll back from the
docs alone; the security checklist is re-run and passes.

## v1.1 — Visual workflow system

Depends on: v1.0's stable API.

| Item | Why |
|---|---|
| Node-based pipeline editor over the existing tools | the tool graph is already a DAG; expose it |
| Reusable generation templates (spec + source + checks) | the same bracket, ten times, consistently |
| Workflow persistence and sharing | a template is only useful if it can be handed over |

**Done means:** a workflow authored in the editor replays headlessly through the
same MCP tools, producing identical geometry for a fixed seed.

## v2.0 — Multi-agent 3D design

Depends on: v1.1 (templates) and v1.0 (observability).

| Item | Why |
|---|---|
| Planning agent: brief → spec → engine choice, with a rationale | the routing table is data; an agent can reason over it |
| CAD agent, validation agent, repair agent, rendering agent | each maps to a layer that already exists |
| Orchestration with handoff packets (already built: `create_handoff`) | the protocol exists, the agents do not |
| Collaborative workflow: several agents on one model with per-object ACLs | needs v0.9's ACL |

**Done means:** a multi-agent run produces a model plus a reviewable trace of
which agent changed what, and a repair is attributable and reversible.

---

## Sequencing summary

```
v0.7  auth + cancel + repair evidence        ← done
  └─► v0.8  async jobs + execution hardening + CI coverage
        └─► v0.9  cache + ACL + 3MF + benchmarks + refactor
              └─► v1.0  contract freeze + deployment + observability + type/CVE gates
                    └─► v1.1  visual workflows
                          └─► v2.0  multi-agent design
```

Two items are deliberately *not* on this roadmap: a distributed job queue, and a
fine-grained permission matrix. Neither has a demonstrated need, and both would
add operational surface that a single-maintainer project cannot yet carry.
