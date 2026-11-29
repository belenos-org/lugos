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

## M0 — specification (approved by the maintainer on 2026-11-29 at 17:26)

This section replaces the first M0 task list. It was reviewed by an independent read-only plan reviewer before approval. The toolchain decisions behind it are in [decisions.md](decisions.md) (15:48 and 17:26).

### Goals

- **G1.** A Bun workspace whose minimal `packages/core` installs, type-checks and passes its tests on Bun 1.4.5 and Node 22.
- **G2.** Every M0 gate runs from one local command, `scripts/ci-local.sh`, split into stages and run in podman with pinned images. GitHub Actions calls the same stages, so the two never drift.
- **G3.** The licence and dependency-graph checks fail on planted violations.
- **G4.** `SECURITY.md`, `CONTRIBUTING.md`, `CODEOWNERS`, `.editorconfig` and changesets are in place.
- **G5.** The maintainer accepts ADR 0001 before any code is written.

### Non-goals

- **NG1.** Agent features (M1).
- **NG2.** Publishing, or reserving an npm name or scope.
- **NG3.** Public API report: deferred to M1.
- **NG4.** SBOM: deferred to M8. Package size report: deferred to M1.
- **NG5.** Build tool: deferred to M1.
- **NG6.** Running the README code examples: they stay illustrative until M1.

### Criteria

| ID | Given | When | Then | Task | Evidence |
|---|---|---|---|---|---|
| FR-1 | The workspace | `bun install --frozen-lockfile`, then `bun test`, in `oven/bun:1.4.5-slim` | Both exit 0 | T2 | Executed |
| FR-2 | The same test files | Vitest runs with coverage in `node:22`, with `--network=none` | Exit 0 with core coverage of at least 90 % of lines and 85 % of branches. A planted uncovered branch makes it exit non-zero | T2 | Executed, plus recorded red |
| FR-3 | A `node:*` import in core `src` | Lint runs | It fails and names the file. The same import under `scripts/` passes | T2 | Recorded red |
| FR-4 | A misformatted file | `biome ci` runs | It fails | T2 | Recorded red |
| FR-5 | Core `src` with its own Web-only tsconfig (`types: []`) | Type-check runs | It fails on `process.env` or `Bun.` in core `src`, and on an error that only `noUncheckedIndexedAccess` raises | T2 | Recorded red |
| FR-6 | `bun pm licenses --json` and `bun.lock` | The licence scan runs | It fails on: a licence outside the allow-list; a missing or unknown licence; `UNLICENSED`; `SEE LICENSE IN`; `MIT AND <licence not allowed>`; a package named `@ai-sdk/gateway` or `@vercel/*` (checked in `bun.lock` as well, to cover every platform). It passes on `MIT OR Apache-2.0` and on the real tree | T3 | Automated tests |
| FR-7 | A tracked `.ts`, `.js` or `.mjs` file without `// SPDX-License-Identifier: CECILL-C`, or a `package.json` without `"license": "CECILL-C"`. Fixtures are excluded | The compliance check runs | It fails and names the file | T3 | Automated tests |
| FR-8 | A machine-readable allowed-edges JSON as the single source of truth | The graph check runs | It fails on: an edge that is not allowed; a package missing from the JSON; a runtime dependency in core; a deep import (`@lugos/x/src/...`); a relative import that leaves its package | T4 | Automated tests |
| FR-9 | The GitHub workflow | A static check runs | Images are pinned by digest and actions by commit SHA; there is no publish command; the DCO job fails on a commit without `Signed-off-by`, on both pushes and pull requests | T6 | Automated test |
| D-1 | — | — | The maintainer accepts ADR 0001 | T1 | Maintainer |
| D-2 | — | — | `SECURITY.md`, `CONTRIBUTING.md`, `CODEOWNERS`, `.editorconfig` and `.changeset/config.json` are present, and `changeset status` runs on the host (the images have no git) | T5 | Executed |
| D-3 | — | — | `docs/context/local.md` stays git-ignored | T5 | Executed |
| D-4 | — | — | The public GitHub repository is created and pushed after explicit approval, and its first CI run is green | T7 | Executed |

### Non-functional requirements

- **NFR-1.** Core coverage of at least 90 % of lines and 85 % of branches, measured by Vitest on Node 22.
- **NFR-2.** Every step after install runs in containers with `--network=none`, both locally and on GitHub.
- **NFR-3.** `DO_NOT_TRACK=1` is set, and `bunfig.toml` sets `telemetry = false`.

### Exit definition

M0 exits when all of the following hold:

- `scripts/ci-local.sh` produces the evidence for FR-1 to FR-9 and D-1 to D-3;
- the GitHub workflow is defined;
- an independent fresh-context judge has reviewed the frozen candidate (rubric `slice-acceptance` v1.1.0, weighted mode);
- the maintainer has accepted the milestone report.

D-4 follows once the remote is approved.

### Tasks

Tasks run in order. T3 to T6 all edit the root `package.json` and `scripts/ci-local.sh`, so they cannot run in parallel.

| # | Deliverable | Blocked by |
|---|---|---|
| T1 | ADR 0001 (`docs/decisions/0001-foundations.md`). It covers: name, licence, MVP scope, abandonment criteria, layout, pinned toolchain, test-runner rationale, licence policy, fixture convention and deferrals. Probes: P1 (TypeScript 7.0.2 type-checks the workspace and its licences pass, else pin TypeScript 6) and P2 (multi-arch index digests) | — |
| T2 | Tracer bullet: workspace, `bunfig.toml`, split tsconfigs, `packages/core` with its README and `sideEffects: false`, Biome (`noNodejsModules` in core, `noExplicitAny` in `src`), Vitest scoped to core, and `scripts/ci-local.sh` with stages | T1 accepted |
| T3 | Licence scan and SPDX check, with tests | T2 |
| T4 | Allowed-edges JSON and `scripts/check-deps.ts`, with tests. `AGENTS.md` and `design.md` point to the JSON | T3 |
| T5 | Repository files and changesets | T3 |
| T6 | A GitHub Actions workflow that calls the `ci-local.sh` stages through podman, a DCO job, and a static workflow test | T2–T5 |
| T7 | Create the public GitHub repository, push, and observe the first CI run | Explicit approval |

Rules for every task:

- One `git commit -s` per task, directly on `main`.
- At most three correction attempts per task.
- Planted-violation fixtures are generated in a temporary directory at test time, so they never break the real gates.
- Each task gets a limited self-review (small-task mode). M0 exit gets the independent judge described above.

## Way of working

- **One milestone at a time.** Each milestone ends with a short report to the maintainer: evidence for every exit criterion, what changed in the design, and the next milestone.
- **Test first.** Observe red before green, and keep commits small.
- **Write ADRs** for every open design question when you reach it.
- **Keep `README.md` truthful.** When a feature ships, update its section. When a design changes, change the README in the same commit.
