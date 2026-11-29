# Plan

Effort is in **agent-weeks**: a week of supervised work by a coding agent. These are estimates, not measurements. The uncertainty ranges from ×0.75 to ×1.4. Maintainer review time comes on top, at about 20–30 %.

## Milestones and exit criteria

| Milestone | Scope | Effort | Exit criteria (all must hold) |
|---|---|---|---|
| **M0 — Foundations** | ADR 0001, workspace, tooling, CI, licence checks | 0.5 | ADR accepted by the maintainer. `bun install` and `bun test` green on an empty package. Licence scan and dependency-graph check run in CI and fail on a planted violation. `SECURITY.md`, `CONTRIBUTING.md`, changesets in place. Remote repository created **only with approval** |
| **M1 — Core** | `core`, `testing`, `provider-openai-compatible` | 5.25 | Core coverage ≥ 90 % of lines and ≥ 85 % of branches. 0 outbound requests in the suite (`denyNetwork`). Example "agent + one tool" runs on Bun 1.4 and Node 22. Streaming, cancellation and budgets tested: a run stops with `budget` or `max_steps` in 100 % of limit cases. Chat, embeddings and transcription validated by cassettes, plus **one** live smoke test against Scaleway **with approval** |
| **M2 — Tools, RAG, HITL** | `tools`, `rag`, `hitl`, basic scorers | 4.25 | The mandatory filter cannot be bypassed (property tests). An approval survives a process restart and the run resumes. The 30-question golden set runs offline in replay |
| **M3 — MVP for the first consumer** | `elysia`, `protocols/ag-ui`, `protocols/a2ui`, examples "reader conversation" and "summary to validate" | 2.5 | A test Nuxt page receives AG-UI events. 0 citations of a draft. Correct abstention ≥ 90 % on out-of-corpus questions. 100 % of A2UI outputs valid against the closed catalogue. Network capture shows only the provider (and an optional OTel collector). No `@ai-sdk/gateway` or `@vercel/*` in the tree |
| M4 — Quality | `evals` complete, `guardrails` | 2.75 | Reproducible evaluation reports (same seed, same score in replay). Indirect prompt injection planted in an article blocked in ≥ 95 % of cases |
| M5 — Durable | `workflow`, `memory` | 6.5 | Scheduled topic scout resumes after a hard kill without double execution (idempotency tested). Optimistic concurrency of `Store` tested |
| M6 — Interop | `multi-agent`, `protocols/mcp`, `protocols/a2a`, `otel` | 5.75 | Interop with the official MCP example server. OTel spans follow the `gen_ai.*` conventions. With OTel disabled: 0 spans and 0 exports |
| M7 — Optimisation | `optimize` | 3.5 | Gains measured on the validation split, not the training split. A candidate is adopted only after human review of its diff. The cost ledger stays within `maxCost` |
| M8 — 1.0 | Stabilisation | 2 | API frozen (type report). Guides for each package. 5 examples executed in CI. SBOM and licences clean. npm publication **with approval** |

**MVP = M0 to M3, about 12.5 agent-weeks** (range 9 to 17). Full version: about 33 agent-weeks (25 to 45). Maintenance afterwards: 15–25 % per year.

## Abandonment criteria

Stop building lugos and fall back to "a thin layer of our own ports over existing permissive libraries", after reporting to the maintainer, if any of these holds:

1. The MVP exceeds **17 agent-weeks**, or M3 slips by more than 50 %.
2. A thinner alternative reaches the same M3 criteria with at least **40 % less adapter code**.
3. Maintaining lugos takes more than **25 %** of the first consumer's development time over two quarters.
4. After 12 months there is no second user or external contributor, **and** lugos brings nothing beyond the first consumer.
5. A security flaw in the core cannot be fixed within 7 days.
6. An existing framework meets every requirement: fully free licence, zero telemetry, no hosted default, Bun/Elysia, persisted HITL and AG-UI, with demonstrated maturity.

## M0 — detailed tasks

1. **ADR 0001** (`docs/decisions/0001-foundations.md`): name, licence (CeCILL-C, already decided), MVP scope (M1–M3), abandonment criteria, the open design questions answered so far, workspace layout, and the toolchain versions pinned.
2. **Workspace.**
   - Root `package.json`: `private`, `type: module`, Bun workspaces `packages/*`, `"license": "CECILL-C"`.
   - `tsconfig.base.json` in strict mode.
   - One empty package `packages/core`, with an SPDX header and one passing test.
3. **Tooling.**
   - Formatter and linter, with a rule that forbids `node:*` in `packages/core`.
   - Dependency-graph check (allowed edges as in [design.md](design.md#package-boundaries-and-dependency-budget)).
   - Licence scanner with an allow-list (MIT, Apache-2.0, BSD-2/3-Clause, ISC, 0BSD, CECILL-C, CECILL-B) and a deny-list of package names (`@ai-sdk/gateway`, `@vercel/*`).
   - Changesets.
4. **Test harness.** `bun test` everywhere; a Node 22 job running the same suite (through the test runner chosen in the ADR); coverage thresholds.
5. **CI definition.** It contains format, lint, type-check, tests on Bun and Node, coverage, licence scan, dependency graph, SBOM (CycloneDX) and package size report. **Publishing is never part of CI.**
6. **Repository files:**
   - `SECURITY.md` (private reporting);
   - `CONTRIBUTING.md` (DCO, test-first, checks);
   - `CODEOWNERS`;
   - `.editorconfig`;
   - `.gitignore`, which must keep `docs/context/local.md` ignored.
7. **Ask the maintainer** for the remote host and visibility. Only then create the remote and push.

## Way of working

- **One milestone at a time.** Each milestone ends with a short report to the maintainer: evidence for every exit criterion, what changed in the design, and the next milestone.
- **Test first.** Observe red before green, and keep commits small.
- **Write ADRs** for every open design question when you reach it.
- **Keep `README.md` truthful.** When a feature ships, update its section. When a design changes, change the README in the same commit.
