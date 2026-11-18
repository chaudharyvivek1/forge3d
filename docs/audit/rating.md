# G. Final engineering rating

Scores are out of 10 and are **judgements against the code as it stands after
v0.7.0**, with the evidence for each. Where a score is limited by something
environmental (no Blender, no live API keys), the text says so rather than
guessing.

| Dimension | Score | One-line verdict |
|---|---:|---|
| Architecture | **8.5** | clean layering, one interface per layer, six engines behind one contract |
| Geometry capabilities | **7.5** | strong procedural/image/validation; CAD and 3MF are the weak ends |
| AI / MCP integration | **9.0** | 22 tools, all returning compact JSON with hints — the best part of the project |
| Security | **8.0** | no critical finding; auth model added in 0.7.0; process isolation still not a boundary |
| Reliability | **8.5** | durable jobs, heartbeats, crash recovery, `uncertain` state; cancellation added |
| Performance | **6.5** | no cache, no benchmarks, blocking generation; nothing measured, nothing claimed |
| Test quality | **8.5** | 519 tests, 82 % coverage, contract-shaped assertions; three modules under-tested |
| Documentation | **8.5** | honest, why-oriented prose; thin on deployment and troubleshooting |
| Production readiness | **7.0** | one blocking gap closed, two (async jobs, deployment reference) remain |
| **Overall engineering quality** | **8.2** | a real 0.6 toolchain with the discipline of a 1.0 project and the gaps of a 0.6 one |

## How each score was reached

**Architecture — 8.5.** `Backend`, `GenerationProvider` and `Check` are the only
abstractions and each earns its place; dependency direction is one-way and there
are no module-level cycles. Deductions for a 1,200-line `server.py` holding four
responsibilities (A2, ISS-09) and a CLI that re-implements the pipeline.

**Geometry — 7.5.** The procedural library (1,097 lines of surfaces and planets,
99 % covered) and the image backend are genuinely good. Validation is
profile-aware and actionable. Deductions: CadQuery at 33 % coverage and never run
in CI (ISS-05), no 3MF writer (ISS-12), no self-intersection check (ISS-18).

**AI/MCP — 9.0.** This is where the project is better than its peers: every tool
returns a small dict, every failure carries a `hint` naming the next action, no
tool ever returns geometry, and the tool list is asserted by test. `model_card`
and `context` exist specifically so a mesh never eats a context window. The only
deduction is that a long generation blocks the call (ISS-04), which is an agent
experience problem, not a protocol one.

**Security — 8.0.** Zero critical findings, and the reasons are structural (no
`shell=True` anywhere, output paths resolved and confined, an allowlist-based
SSRF guard with DNS-rebinding pinning). The 0.7.0 auth model closes the one high
finding. Held below 9 because in-process execution of untrusted code remains
available on stdio (ISS-06), memory limits default to off (M2), and process
isolation is *correctly* not described as a sandbox — which means a determined
payload still shares the kernel.

**Reliability — 8.5.** The `uncertain` job state is the mark of a maintainer who
has been burned by a double-billed retry. Heartbeats, atomic writes, tolerant
reads, stale recovery and now cancellation. Deductions for the missing retry
policy (deliberate) and for a job that cannot outlive its request (ISS-04).

**Performance — 6.5.** Not a criticism of speed; a criticism of *knowledge*. There
are no benchmarks, so nobody — including this audit — can say whether a 200k-face
validation takes 200 ms or 20 s. Add the missing cache and a benchmark, and this
becomes an 8.

**Test quality — 8.5.** 519 tests in 2 min 53 s, 82 % statements, and the
assertions are about contracts ("every code backend declares that it executes
user code") rather than about lines. Deductions: `sandbox_runner` at 0 %, the CLI
at 54 %, and CadQuery/STEP untested in CI.

**Documentation — 8.5.** The changelog that admits past mistakes, the module
docstring that is a threat model, and `doctor` reporting reality instead of
hopes. Deductions: no deployment reference, no troubleshooting page, and — until
this audit — no architecture or feature-verification document.

**Production readiness — 7.0.** As of 0.7.0 a shared deployment is defensible:
identities, scopes, tenant isolation, cancellation. It is not yet *operable*: no
metrics, no async jobs, no reference deployment, no type checking, no CVE gate.
That is a v1.0 list, and it is a realistic one.

## What would move the overall number most

1. **`async_create_model`** (ISS-04) — removes the largest single failure mode.
2. **Benchmarks** (ISS-15) — turns "performance" from an opinion into a number.
3. **A deployment reference** (ISS-16) — the difference between "it works on my
   laptop" and "we run this".

None of the three requires new architecture. All three are scheduled in
[roadmap.md](roadmap.md) before v1.0.
