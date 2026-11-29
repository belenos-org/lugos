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

## M1 — specification (proposed on 2026-11-29)

This specification is **pending the maintainer's approval**. The design decisions it relies on are in [ADR 0002](../decisions/0002-core-runtime-and-provider-contract.md), which is also proposed.

### Goals

- **G1.** An application defines an agent with a model, tools, middleware and a budget, then runs it. It receives one ordered stream of typed events and a result derived from that stream, on both Bun and Node 22.
- **G2.** Every run ends predictably. A limit, an abort, a denial or an interrupt stops it with an explicit reason, and an interrupted run can be resumed in another process.
- **G3.** Any OpenAI-compatible endpoint (Scaleway first) provides chat with streaming, tool calls and JSON output, plus embeddings and transcription. This goes through an adapter that the application constructs.
- **G4.** Tests are deterministic and offline: scripted models, cassettes, a fixed clock and fixed ids, and network denial.

### Non-goals

- `defineTool`, schema conversion, tool timeouts and result size limits (M2, `@lugos/tools`).
- Retrieval (`rag`), persisted approvals (`hitl`), scorers (M2).
- AG-UI and A2UI mapping, and the Elysia plugin (M3).
- Memory and workflows (M5); OpenTelemetry (M6).
- A tool-forced fallback for structured output.
- Publication.

### Criteria

The seam for each criterion is the package's public API. Core criteria use a local scripted model; provider criteria replay cassettes.

| ID | Given | When | Then |
|---|---|---|---|
| FR-C1 | An agent whose model streams text | `run` is iterated | Events arrive as `run.started`, `step.started`, `text.delta`…, `usage`, `run.finished { stopReason: 'end' }`. `result.output` equals the concatenated text |
| FR-C2 | Any scripted scenario: end, max steps, budget, abort, denial, interrupt or model error | The run completes | Exactly one terminal event is emitted, and it is the last one |
| FR-C3 | A run handle | Only `result` is awaited, or the handle is iterated twice | `result` resolves without iteration; a second iteration throws |
| FR-C4 | `maxCost` without a price for `model.id`, or with a different currency | `defineAgent` is called | It throws `LugosConfigError`. Defining an agent or importing any package performs no I/O |
| FR-T1 | The model calls a tool | The run continues | `tool.call` then `tool.result` are emitted; the next request contains the result as a `tool` part; the run ends with `end` |
| FR-T2 | One turn returns 3 calls with `maxParallelTools: 2` | The tools run | At most 2 run at the same time; `tool.result` events follow call order |
| FR-T3 | A tool throws, its name is unknown, or its input is invalid | The loop handles the call | An error tool result goes back to the model, and the run continues |
| FR-T4 | A user input and a tool result containing instructions | Requests are built | No untrusted content appears in a `system` message |
| FR-T5 | `maxSteps: 2` and a model that always calls a tool | The run proceeds | The model is called exactly 2 times, and the run ends with `max_steps` |
| FR-B1 | `maxOutputTokens` | Each request is built | `maxOutputTokens` is at most what remains. When nothing remains, the run ends with `budget` and the model is not called |
| FR-B2 | `maxInputTokens` smaller than the request's UTF-8 size | The step starts | The run ends with `budget`, and the model is not called |
| FR-B3 | `maxCost` and a price table | The worst case exceeds the remaining money, or the actual usage reaches the limit | The run stops with `budget`, before the call or before the next call |
| FR-B4 | A price table | Each model call ends | A `usage` event carries the tokens and the cost |
| FR-B5 | 200 generated scripts and budgets (fixed seed) | They run | 100 % of the runs that reach a limit end with `budget` or `max_steps` |
| FR-X1 | An abort during a model stream or during a tool | The signal fires | The model or tool signal is aborted, the run ends with `aborted`, and nothing follows |
| FR-X2 | The model stream fails | The run handles it | `run.error` is emitted with a serializable `{ name, message, code? }` |
| FR-M1 | `beforeModel` returns `deny` | A step starts | A `decision` event is emitted, the run ends with `denied`, and the model is not called |
| FR-M2 | `beforeTool` returns `deny` | A call arrives | The tool does not run, a denied result goes back to the model, and the run continues |
| FR-M3 | `afterModel` returns `guide` | A reply arrives | The reply is discarded, the feedback is added, and a new step starts |
| FR-M4 | Two middleware; the first returns `deny` | A hook runs | The second is not called |
| FR-I1 | A tool with `needsApproval: true` | The model calls it | The run emits `interrupt { request, state }` and ends with `interrupted`; the tool does not run |
| FR-I2 | The state is serialized to JSON, then `resume` runs with approval on a new agent instance | The run resumes | The tool runs, and the events after the resume equal those of an auto-approved run |
| FR-I3 | The same resume with `denied` | The run resumes | A denied result goes back to the model |
| FR-S1 | An agent with an `output` schema | The run ends | The request carries `responseFormat: json` with the schema. A valid answer gives a typed `result.output`; an invalid one gives `run.error` with `code: 'output_invalid'` |
| FR-K1 | `fakeModel(script)` | It is called past its script | Scripted turns replay in order; the extra call throws |
| FR-K2 | `denyNetwork()` installed for the suite | `fetch`, `WebSocket` or `EventSource` is used | It is refused and recorded. The whole suite ends with 0 attempts |
| FR-K3 | `recordReplay` in replay mode | A request has no matching cassette | It throws. A matching request returns the recorded response |
| FR-K4 | `recordReplay` in record mode with an `Authorization` header | It writes a cassette | The secret is absent from the file |
| FR-P1 | A chat SSE cassette | It is streamed | Text deltas, usage (final-chunk or cumulative style) and the mapped finish reason come out |
| FR-P2 | Tool-call fragments keyed by `index`, two calls in parallel | They are streamed | Two complete `tool-call` parts come out, with JSON input |
| FR-P3 | `responseFormat: json` | A request is sent | Its body contains `response_format: { type: 'json_schema', … }` |
| FR-P4 | A 429 with `Retry-After` or `x-ratelimit-reset-requests`, then a 200; a 401; an abort | The provider calls | It retries up to `maxRetries` with the injected sleep. 401 and abort are never retried. Both error envelopes give a typed `ProviderError` |
| FR-P5 | The provider configuration | It is constructed and used | Without `baseURL` it throws. `apiKey()` is read at every request. Only the supplied `fetch` is used |
| FR-P6 | Stream EOF without `[DONE]` or a finish reason | The stream is read | `finish { unified: 'interrupted' }` comes out |
| FR-P7 | An embeddings cassette | `embed` runs | The input order is kept, and `dimensions` is passed |
| FR-P8 | A transcription cassette | `transcribe` runs | A multipart body with file, model and language is sent; text (and segments when they are returned) comes out |
| FR-E1 | `examples/agent-with-tool` | It runs on Bun 1.4.5 and Node 22 | It ends with `end` and the tool's answer |
| FR-E2 | Each package README | `check` and the tests run | Every `ts` block type-checks and runs |

### Deliverables

- **D-1.** ADR 0002 is accepted.
- **D-2.** `api/*.d.ts` snapshots are committed, and the size report is printed in `check`.
- **D-3.** The README sections for `core`, `testing` and the provider, the quick look and the port list in `AGENTS.md` match the shipped API.
- **D-4 (approval needed).** One live smoke test against Scaleway (chat with a tool, embeddings, transcription) records real cassettes that replace the written ones. The maintainer supplies the key at run time.

### Non-functional requirements

- **NFR-1.** Core coverage of at least 90 % of lines and 85 % of branches (Vitest on Node 22).
- **NFR-2.** 0 network attempts in the suite (FR-K2), and every stage runs with `--network=none`.
- **NFR-3.** Size targets in non-test lines: `core` ≤ 2,000, `provider-openai-compatible` ≤ 800, `testing` ≤ 800. They are measured with a line count of `src/`, and exceeding one needs a note in the ADR.

### Tasks

| # | Deliverable | Owner | Blocked by |
|---|---|---|---|
| T1 | ADR 0002 accepted; port lists in `AGENTS.md` and the README synchronised | Coordinator | — |
| T2 | Build and delivery tooling: `tsc -b` with exports to `dist`, API snapshots, size report, README-example harness, skeletons of `testing` and `provider`, and `eventsource-parser` | Coordinator | T1 |
| T3 | **Tracer bullet**: core contract types and a run that streams text (FR-C1, FR-C3, FR-C4), a local scripted model, and the outer check `examples/agent-with-tool` marked as expected to fail | Coordinator | T2 |
| T4 | Tool loop (FR-T1 to FR-T5) | Coordinator | T3 |
| T5 | Budgets (FR-B1 to FR-B5) | Coordinator | T4 |
| T6 | Cancellation and errors (FR-X1, FR-X2, FR-C2) | Coordinator | T5 |
| T7 | Middleware decisions (FR-M1 to FR-M4) | Coordinator | T6 |
| T8 | Interrupt and resume (FR-I1 to FR-I3) | Coordinator | T7 |
| T9 | Structured output (FR-S1) | Coordinator | T8 |
| T10 | `@lugos/testing` (FR-K1 to FR-K4) and the suite-wide `denyNetwork` wiring | Worker A (`packages/testing/**`) | T3 |
| T11 | Provider chat (FR-P1 to FR-P6) | Worker B (`packages/provider-openai-compatible/**`) | T3 |
| T12 | Provider embeddings and transcription (FR-P7, FR-P8) | Worker B | T11 |
| T13 | The example passes on both runtimes (FR-E1, FR-E2), plus the README and `AGENTS.md` updates (D-3) | Coordinator | T9, T10, T12 |
| T14 | Live smoke test (D-4) | Coordinator | T13 and explicit approval with a key |

Rules:

- **Parallelism.** T10 and T11/T12 run in parallel with T4–T9, on exclusive paths. Root files (`package.json`, `bun.lock`, configuration and `api/`) belong to the coordinator, who integrates them after each worker returns.
- **Commits.** One signed commit per task.
- **Review.** Each task gets a limited self-review. M1 exits after an independent judge (rubric `slice-acceptance` v1.1.0, weighted mode) and the maintainer's acceptance.

## Way of working

- **One milestone at a time.** Each milestone ends with a short report to the maintainer: evidence for every exit criterion, what changed in the design, and the next milestone.
- **Test first.** Observe red before green, and keep commits small.
- **Write ADRs** for every open design question when you reach it.
- **Keep `README.md` truthful.** When a feature ships, update its section. When a design changes, change the README in the same commit.
