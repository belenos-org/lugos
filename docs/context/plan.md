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

**Status:** done

The maintainer approved this specification on 2026-11-29 at 22:08. The design decisions it relies on are in [ADR 0002](../decisions/0002-core-runtime-and-provider-contract.md), which is also proposed. An independent plan review found five blocking gaps; this revision fixes them. A second revision applies the code and test architecture of [ADR 0003](../decisions/0003-code-and-test-architecture.md): criteria FR-A1 to FR-A4 and the task changes marked *ADR 0003*.

### Goals

- **G1.** An application defines an agent with a model, tools, middleware and a budget, then runs it. It receives one ordered stream of typed events and a result derived from that stream, on both Bun and Node 22.
- **G2.** Every run ends predictably. A limit, an abort, a denial or an interrupt stops it with an explicit reason, and an interrupted run can be resumed in another process.
- **G3.** Any OpenAI-compatible endpoint (Scaleway first) provides chat with streaming, tool calls and JSON output, plus embeddings and transcription. This goes through an adapter that the application constructs.
- **G4.** Tests are deterministic and offline: scripted models, cassettes, a fixed clock and fixed ids, and network denial.

### Non-goals

- `defineTool`, schema conversion, tool timeouts and result size limits (M2, `@lugos/tools`).
- Retrieval, persisted approvals and scorers (M2).
- AG-UI and A2UI, and the Elysia plugin (M3).
- Memory and workflows (M5); OpenTelemetry (M6).
- Deferred by ADR 0002:
  - file parts;
  - `object.delta`;
  - `interrupt` from the `after*` hooks;
  - tool-forced output;
  - a token counter;
  - `x-ratelimit-reset-*` parsing.
- Publication.

### Criteria

The seam for each criterion is the package's public API. Core criteria use a local scripted model with fixed ids and clock. Provider criteria replay cassettes. Each criterion has one acceptance test whose name starts with its ID (ADR 0003, section 5).

| ID | Given | When | Then |
|---|---|---|---|
| FR-C1 | An agent whose model streams text | `run` is iterated | Events arrive as `run.started`, `step.started`, `text.delta`…, `usage`, `run.finished { stopReason: 'end' }`. `result.output` equals the concatenated text |
| FR-C2 | Any scripted scenario: end, max steps, budget, abort, denial, interrupt or model error | The run completes | Exactly one terminal event is emitted, and it is the last one |
| FR-C3 | A run handle | Only `result` is awaited; the handle is iterated twice; or it is iterated after `result` drained it | `result` resolves without iteration; the second and the late iteration throw |
| FR-C4 | `maxCost` without a price for `model.id`, or with a different currency | `defineAgent` is called | It throws `LugosConfigError`. Importing any package and defining an agent add no `globalThis` key, start no timer and call no `fetch` |
| FR-T1 | The model calls a tool | The run continues | `tool.call` then `tool.result` are emitted; the next request contains the result as a `tool` part; the run ends with `end` |
| FR-T2 | One model reply returns 3 tool calls with `maxParallelTools: 2` | The tools run | At most 2 run at the same time; `tool.result` events follow call order, even when completion order differs |
| FR-T3 | A tool throws, its name is unknown, or its input is invalid | The loop handles the call | An error tool result goes back to the model, and the run continues |
| FR-T4 | A user input and a tool result containing instructions | Requests are built | No untrusted content appears in a `system` message |
| FR-T5 | `maxSteps: 2` and a model that always calls a tool | The run proceeds | The model is called exactly 2 times, and the run ends with `max_steps` |
| FR-B1 | `maxOutputTokens: 100`, with 60 already used | The next request is built | Its `maxOutputTokens` is 40. With 100 used, the run ends with `budget` and the model is not called |
| FR-B2 | `maxInputTokens` equal to `requestByteLength(request)`, then 1 below it | The step starts | Equal: the model is called. One below: the run ends with `budget` and the model is not called |
| FR-B3 | `maxCost` and a price table such that no positive output-token bound fits the remaining money | The step starts | The run ends with `budget` and the model is not called. When the bound fits, the request's `maxOutputTokens` is the largest value that fits |
| FR-B4 | A price table | Each model call ends | A `usage` event carries the tokens and the cost |
| FR-B5 | 200 scripts and budgets generated from a fixed seed, each with its expected stop computed independently of the core | They run | Every run stops with its expected reason; total cost ≤ `maxCost`; no call starts without fitting the remaining budget |
| FR-B6 | A model that reports no usage | The call ends | It is charged at the worst case; the `usage` event has `estimated: true`; `maxCost` is never exceeded |
| FR-X1 | An abort during a model stream, during a tool (including one that ignores its signal), or before `run` | The signal fires | The model or tool signal is aborted and the run ends with `aborted` at once, with nothing after it. With a signal aborted before `run`, the model is never called |
| FR-X2 | The model stream fails | The run handles it | `run.error` is emitted with a serializable `{ name, message, code? }` |
| FR-M1 | `beforeModel` returns `deny` | A step starts | A `decision` event is emitted, the run ends with `denied`, and the model is not called |
| FR-M2 | `beforeTool` returns `deny` or `guide` | A tool call arrives | The tool does not run; a denied result or the feedback goes back to the model; the run continues |
| FR-M3 | `afterModel` returns `guide` | A reply arrives | The reply is discarded but charged, the feedback is added, and a new step starts (it counts towards `maxSteps`) |
| FR-M4 | Two middleware; the first returns `deny` | A hook runs | The second is not called |
| FR-I1 | A tool with `needsApproval: true`, called in a batch with a tool that needs no approval | The model calls both | The other tool runs; the run emits `interrupt { request, state }` and ends with `interrupted`; the approval tool does not run |
| FR-I2 | The state is serialized to JSON, then `resume` runs with `approved` on a new agent instance | The run resumes | `run.started` has the original `runId`. From the approved tool call's `tool.result` onward, the events equal those of a run approved without interruption (ids compared after normalisation) |
| FR-I3 | The same resume with `denied` | The run resumes | A denied result goes back to the model |
| FR-S1 | An agent with an `output` schema | The run ends | The request carries `responseFormat: json` with the schema. A valid answer gives a typed `result.output`; an invalid one gives `run.error` with `code: 'output_invalid'` |
| FR-K1 | `fakeModel(script)`, `fixedClock` and `sequentialIds` | They are used past the script | Scripted turns, times and ids are deterministic; the extra model call throws |
| FR-K2 | The suite-wide `denyNetwork` | Any test file runs | `fetch`, `WebSocket` and `EventSource` are refused and recorded; each file ends with 0 attempts. Its own tests use a scoped instance |
| FR-K3 | `recordReplay` in replay mode | A request has no matching cassette | It throws. A matching request returns the recorded response |
| FR-K4 | `recordReplay` in record mode with an `Authorization` header and a key-like value | It writes a cassette | Neither secret is in the file |
| FR-K5 | A committed cassette containing a key-like string | `check` runs | It fails and names the file |
| FR-P1 | Chat SSE cassettes in both usage styles | They are streamed | Text deltas, the last reported usage and the mapped finish reason come out |
| FR-P2 | Tool-call fragments keyed by `index`, two calls in parallel | They are streamed | Two complete `tool-call` parts come out, with JSON input |
| FR-P3 | `responseFormat: json` | A request is sent | Its body contains `response_format: { type: 'json_schema', … }` and `stream_options.include_usage` |
| FR-P4 | A 429 with `Retry-After` then a 200; a 503 three times with `maxRetries: 2`; a 401; an abort | The provider calls | It retries with the injected sleep, gives up after 2 retries with a `ProviderError`, and never retries the 401 or the abort. Both error envelopes are parsed |
| FR-P5 | The provider configuration | It is constructed and used | Without `baseURL` it throws. `apiKey()` is read at every request. A supplied `fetch` is used; otherwise `globalThis.fetch` is read at call time; construction performs no I/O |
| FR-P6 | Stream EOF without `[DONE]` or a finish reason | The stream is read | `finish { unified: 'interrupted' }` comes out |
| FR-P7 | An embeddings cassette | `embed` runs | The input order is kept, and `dimensions` is passed |
| FR-P8 | A transcription cassette | `transcribe` runs | A multipart body with file, model and language is sent; text, and segments when they are returned, come out |
| FR-D1 | The committed API snapshot | An exported type changes without `--update` | `check` fails and names the package; `--update` regenerates the file |
| FR-D2 | A README `ts` block with a type error | `check` runs | It fails. Blocks tagged `ts runnable` run under both runners |
| FR-D3 | The packages | `check` runs | The size report prints the files, the gzip size and the line count of each package, and warns above the targets |
| FR-E1 | `examples/agent-with-tool` (scripted model) | It runs as a test under Bun 1.4.5 and Node 22 | It ends with `end` and the tool's answer |
| FR-A1 | Planted fixtures: an import from an inner layer to an outer one (`core/src/domain` → `runtime`, `provider/src/mapping` → `transport`); a source file directly under `src/` other than `index.ts`; an acceptance test that reaches its own package other than through an entry point (`exports` target under `src/`), or another package by a deep path; and import-like text inside a comment, a string, a template literal (with `${}`) and a regular-expression literal | `check` runs | The first three fail and name the file and the rule; the import-like text is ignored, while real `import`, `export … from` and `import()` specifiers are still checked |
| FR-A2 | One planted fixture per forbidden identifier of ADR 0003, section 1, in `core/src/domain` and in `provider/src/mapping`, plus an identifier that merely contains one (`UpdateDate`) | `check` runs | Each forbidden identifier fails and is named with its file; `UpdateDate` passes |
| FR-A3 | A criterion ID of a milestone `plan.md` marks as in exit, with no test named `<ID>:`; a duplicated ID; `FR-B1` covered only by a test named `FR-B10:` | `check` runs | It fails and names the ID. For a milestone not in exit, missing IDs are only listed, so per-task commits stay green |
| FR-A5 | Planted fixtures: a module named `utils` or `helpers`; `Date`, `performance`, `Math.random` or `crypto` in `core/src/runtime` outside the `Clock` and `IdGen` implementations; `vi.mock`, `mock.module` or an assignment to `globalThis.fetch` in a test file | `check` runs | Each fails and names the file and the rule |
| FR-A4 | `modelPortContract(makePort)` and its fixed scenarios from `@lugos/testing/contracts` | It runs against `fakeModel`, against the provider over cassettes recorded for those scenarios, and against a planted port that emits a part after `finish` | The first two pass every case; the planted port fails the ordering case |

### Deliverables

- **D-1.** ADRs 0002 and 0003 are accepted.
- **D-2.** The README sections for `core`, `testing` and the provider, the quick look and the README's port list match the shipped API. (`AGENTS.md` lists no ports since its rewrite of 2026-11-29.)
- **D-3 (approval needed).** One live smoke test against Scaleway (chat with a tool, embeddings, transcription), run through the `live` stage, records real cassettes that replace the written ones. The maintainer supplies the key at run time.

### Non-functional requirements

- **NFR-1.** Core coverage of at least 90 % of lines and 85 % of branches (Vitest on Node 22).
- **NFR-2.** 0 network attempts (FR-K2), and every stage except `live` runs with `--network=none`.
- **NFR-3.** Size targets in non-test lines: `core` ≤ 2,000, `provider-openai-compatible` ≤ 800, `testing` ≤ 800. The size report measures them (FR-D3), and exceeding one needs a note in the ADR.
- **NFR-4.** Acceptance tests reach their own package only through its entry points, and other packages only by name (checked by FR-A1). Unit tests may target any layer, with fakes only for ports (ADR 0003, section 5).

### Tasks

| # | Deliverable | Owner | Blocked by |
|---|---|---|---|
| T1 | ADRs 0002 and 0003 accepted; port lists in `AGENTS.md` and the README synchronised; the glossary linked from `AGENTS.md` | Coordinator | — |
| T2 | Build and delivery tooling:<br>- build tsconfigs and the solution file, `exports` to `dist`, `files`, a build in each test stage;<br>- root `workspace:*` development dependencies, and Vitest including `packages/*/test` and `examples`;<br>- `@standard-schema/spec` and `eventsource-parser`;<br>- the API snapshot, the size and line report, and the README harness (FR-D1 to FR-D3);<br>- test-only edges in `deps`;<br>- *ADR 0003:* layers and purity in `deps`, with a comment- and string-aware scanner (FR-A1, FR-A2), and `check-criteria.ts` (FR-A3);<br>- the agent-rule checks of [AGENTS.md](../../AGENTS.md) (FR-A5);<br>- skeletons of `testing` and `provider`, with their layer folders | Coordinator | T1 |
| T3 | **Tracer bullet**: every port and contract type frozen and snapshotted, and a run that streams text (FR-C1, FR-C3, FR-C4), with a local scripted model. *ADR 0003:* built as the pure `transition` function plus the shell, with `RunResult` folded from events | Coordinator | T2 |
| T10a | `@lugos/testing`: `denyNetwork` (its own entry point), `recordReplay` and the cassette format, the secret scan (FR-K2 to FR-K5); the coordinator then wires the suite setup | Worker A (`packages/testing/**`) | T2 |
| T4 | Tool loop (FR-T1 to FR-T5) | Coordinator | T3 |
| T5 | Budgets (FR-B1 to FR-B6) | Coordinator | T4 |
| T6 | Cancellation and errors (FR-X1, FR-X2, FR-C2) | Coordinator | T5 |
| T7 | Middleware decisions (FR-M1 to FR-M4) | Coordinator | T6 |
| T8 | Interrupt and resume (FR-I1 to FR-I3) | Coordinator | T7 |
| T9 | Structured output (FR-S1) | Coordinator | T8 |
| T10b | `fakeModel`, `fixedClock` and `sequentialIds` (FR-K1); *ADR 0003:* `modelPortContract` and its scenarios in `@lugos/testing/contracts` (Worker A adds the `./contracts` export), run against `fakeModel` and a planted faulty port (FR-A4) | Worker A | T3, T10a |
| T11 | Provider chat (FR-P1 to FR-P6), split into `mapping` and `transport`; it passes `modelPortContract` over cassettes (FR-A4) | Worker B (`packages/provider-openai-compatible/**`) | T3, T10a; T10b for the FR-A4 part |
| T12 | Provider embeddings and transcription (FR-P7, FR-P8) | Worker B | T11 |
| T13 | The example (FR-E1), the runnable README blocks, and the README and `AGENTS.md` updates (D-2) | Coordinator | T9, T10b, T12 |
| T14 | Live smoke test (D-3) | Coordinator | T13 and explicit approval with a key |

Rules:

- **Parallelism.** Root files (`package.json`, `bun.lock`, configuration, setup files and `api/`) belong to the coordinator, who integrates each worker's return. A change to a frozen port after T3 is announced to the workers before they continue.
- **Commits.** One commit per task, with a DCO sign-off (`git commit -s`).
- **Review.** Each task gets a limited self-review. M1 exits after an independent judge (rubric `slice-acceptance` v1.1.0, weighted mode) and the maintainer's acceptance.

## M2 — specification

**Status:** in progress

The design decisions are in [ADR 0004](../decisions/0004-tools-retrieval-approvals-scorers.md) (tools, retrieval, approvals, scorers) and [ADR 0005](../decisions/0005-provider-authentication.md) (authentication modes). The agent approves this specification under the delegation of 2026-11-29 after an independent review; the maintainer accepts the milestone.

### Goals

- **G1.** A tool is defined from a schema once: the model sees its JSON Schema, its input and output are validated, and it is bounded in time and result size.
- **G2.** An agent answers only from retrieved passages that satisfy a mandatory filter nothing can bypass, cites them, and abstains when nothing is relevant enough (U1).
- **G3.** A human answers an approval request, possibly days later and after a restart, and the run resumes (U2).
- **G4.** A 30-question golden set runs offline and reports deterministic scores (U6).
- **G5.** A provider authenticates with an application key, a personal key per run, other header schemes, or nothing.

### Non-goals

- Workflow suspension (M5); LLM-judge scorers, JSONL datasets, Markdown reports and CI thresholds (M4).
- Durable storage engines: callers write their own `VectorPort` and `ApprovalStore` adapters.
- Per-chunk re-embedding, token-based chunking, reranking, hybrid search.
- Provider cassettes for the golden set (paid; waits for approval).

### Criteria

The seam is each package's public API. Tests run offline with scripted models, the deterministic embedder, fixed clocks and ids.

| ID | Given | When | Then |
|---|---|---|---|
| FR-TL1 | A tool defined from a Standard Schema with JSON Schema support | It is defined and called with invalid input | Its `inputSchema` is the schema's draft-2020-12 input form; the invalid call returns an error result `input_invalid` and the tool does not run |
| FR-TL2 | A tool with an output schema that returns an invalid value | It runs | An error result `output_invalid` goes back to the model and the run continues |
| FR-TL3 | A tool with `timeoutMs` and an injected timeout signal, whose work outlasts it | The timeout fires | The tool's signal is aborted, an error result `tool_timeout` goes back, and the run continues; a run abort still ends with `aborted` |
| FR-TL4 | A result larger than `maxResultBytes`, including multi-byte and escape-heavy text | It is returned | The result is `{ truncated: true, originalBytes, preview }`, valid JSON, at most `maxResultBytes` once serialized, with no split character |
| FR-TL5 | A schema without JSON Schema support and without an explicit `{ schema, validate }`, or a `maxResultBytes` below the minimum | `defineTool` is called | It throws `LugosConfigError` |
| FR-TL6 | A tool defined from a typed schema | Its `execute` is written | Its input parameter has the schema's inferred input type; a wrong use fails type-checking (`@ts-expect-error`) |
| FR-R1 | 500 seeded cases of mandatory and caller filters (conflicting keys, `__proto__`, missing keys, `null` values) over a vector port that ignores filters; and an empty mandatory filter | The retriever runs or is created | Every returned passage satisfies every mandatory clause; the empty mandatory filter throws `LugosConfigError` |
| FR-R2 | A mandatory `{ status: 'published' }` and a model filter `{ status: 'draft' }` | The retrieval tool runs | No passage is returned and the result abstains |
| FR-R3 | A `minSimilarity` and hits above and below it | The retriever runs | Below it: `{ abstain: true, passages: [] }`; otherwise passages in descending similarity, at most `topK`, each with `id`, `documentId`, `content`, `similarity` and `source` |
| FR-R4 | A Markdown document with headings, fenced code (one block longer than `size`) and long sections | It is chunked with `size` and `overlap` | Every chunk is at most `size` code points except an oversize fence or word, which is one chunk; consecutive chunks of a section overlap by at most `overlap`, on a boundary; fenced code is never split; each chunk carries its heading path; the output is identical on a second run; `overlap ≥ size` throws `LugosConfigError` |
| FR-R5 | An indexed document | It is indexed again unchanged, then changed | Unchanged: 0 embedding calls and no write; changed: the document is re-embedded and replaced atomically with ids `${documentId}#${index}` |
| FR-R6 | `vectorPortContract` | It runs against `memoryVectorPort` and a planted port that merges filters | The first passes; the planted port fails the filter case |
| FR-H1 | An agent interrupted for approval | `record` stores it with assignees and a time to live | Each request is `pending` with `createdAt` and `expiresAt` from the clock, and the run state is stored once |
| FR-H2 | A pending request | It is answered, answered again identically, answered differently, and an expired request is answered | The record holds the actor and the time; the repeat returns the same record; the different answer returns `{ kind: 'conflict' }`; the expired one returns `{ kind: 'expired' }` |
| FR-H3 | A run interrupted with a store, then the store serialized to JSON | A new agent and a new store restored from it answer and resume | The run resumes with its original `runId`; the approved tool runs once; the run ends with `end` |
| FR-H4 | A run with two approval requests, one answered; then the resumed run interrupted again | `resumeOptions` is called, then called twice concurrently | It returns `{ ready: false, pending }`; after the second answer it returns the resume options; after the new interrupt only the new request is pending; of two concurrent calls, one gets the options and the other `{ ready: false, reason: 'claimed' }` |
| FR-H5 | A request whose `expiresAt` has passed | It is read and the run resumes | It reads as `expired` and resumes as denied with the reason `expired` |
| FR-H6 | Requests for two assignees created at different times | `queue({ assignee })` is called | It lists that assignee's pending requests by creation time |
| FR-H7 | `approvalStoreContract` | It runs against `memoryApprovalStore` and a planted store that ignores `version` | The first passes, including the conflict on `put` of an existing id and a second `claimRun` on the same version; the planted store fails the compare-and-set cases |
| FR-I4 | An approved answer with an edited `input`, valid then invalid | The run resumes | The tool runs with the edited input and the model receives `{ editedInput, output }`; an invalid edit gives an error result with code `input_invalid` |
| FR-I6 | A tool that throws, a tool that returns `toolError('tool_timeout', …)`, an unknown tool name and a denied call | Their results go back to the model | Each output is `{ code, message }` with `tool_failed`, `tool_timeout`, `unknown_tool` and `denied` respectively |
| FR-B7 | A model port whose error part carries `requestSent: false`, and one without the flag, under a price table | The model call fails | The first charges nothing and emits no usage event; the second is charged at its worst case before `run.error` |
| FR-I5 | A denied answer with a `reason` | The run resumes | The tool result sent to the model contains that reason |
| FR-SC1 | Cases labelled to abstain or answer, observed runs, and a caller `abstained` accessor | `abstainedCorrectly` scores them | Matching cases score 1, others 0; an unlabelled case is reported as not scored |
| FR-SC2 | A run that cites retrieved and unretrieved passage ids, read by a caller `cited` accessor | `citationsInContext` scores it | The score is the share of cited ids retrieved in that run; an answer without citations is not scored |
| FR-SC3 | A run that retrieved a forbidden passage, one with an edited retrieval result, and one with a truncated retrieval result | `noForbiddenSource` scores them | The first scores 0, the edited one is unwrapped and scored, the truncated one is not scored; a run without forbidden passages scores 1 |
| FR-SC4 | Outputs valid and invalid against a schema, and runs under and over a cost limit | `schemaValid` and `costUnder` score them | 1 for valid or under, 0 otherwise; a run without cost is not scored by `costUnder` |
| FR-SC5 | The synthetic golden set (30 questions, 10 out of corpus) with scripted models and the deterministic embedder | `runGoldenSet` runs twice | 0 network attempts; both reports are identical; unscored cases are counted apart, never as 0 |
| FR-AU1 | `apiKey` returning `k1` then `k2`, and a 503 then a 200 | One model call runs | The two attempts carry `Bearer k1` and `Bearer k2`; an asynchronous `apiKey` is awaited |
| FR-AU2 | No `apiKey` and no `authorization` header | A model call runs | The request has no `authorization` header |
| FR-AU3 | `headers: async () => ({ 'api-key': 'h' })` and no `apiKey`; a per-model `apiKey` override; and headers `Authorization` and `content-type` set by the caller in different cases | Model calls run | The first carries `api-key: h` and no `authorization`; the override's key is used for its model only; the later source wins case-insensitively and `content-type` stays the adapter's |
| FR-AU4 | An `apiKey` that throws, rejects or returns `''`, with `maxRetries: 2`; and an abort while an async `apiKey` is pending | A run starts | 0 fetches and 0 sleeps; the run ends with `run.error` carrying code `credentials_unavailable` and no usage charged; the abort ends the run with `aborted` at once |
| FR-AU5 | One agent and two concurrent runs with per-run models keyed by two sentinels | Both finish, and one is interrupted and resumed with a third key | Each request carries its own key; no sentinel appears in any event, `RunResult` or serialized state; a per-run model with another `id` throws `LugosConfigError` |
| FR-AU6 | Recording with `authorization`, `api-key`, `x-api-key` and a header listed in `redactHeaders` | Cassettes are written | None of the values is in the files |

### Deliverables

- **D-1.** ADRs 0004 and 0005 accepted.
- **D-2.** READMEs of `tools`, `rag`, `hitl`, `evals`, the provider and the core, and the root README sections, match the shipped API; the glossary gains the M2 terms.

### Non-functional requirements

- **NFR-1.** Coverage of at least 90 % of lines and 85 % of branches for the core and the four new packages (Vitest on Node 22).
- **NFR-2.** 0 network attempts; every stage except `live` runs with `--network=none`.
- **NFR-3.** Size targets in non-test lines: tools ≤ 500, rag ≤ 900, hitl ≤ 700, evals ≤ 400, testing ≤ 1,100; the core stays ≤ 2,000.

### Tasks

Each task ships its package's README, API snapshot and changeset in the same change (AGENTS.md).

| # | Deliverable | Owner | Blocked by |
|---|---|---|---|
| T1 | ADRs 0004 and 0005 accepted; glossary terms; design.md open question 5 closed; this specification approved; Beads tasks | Coordinator | — |
| T2a | Root and graph scaffolding: manifests and skeletons of `tools`, `rag`, `hitl`, `evals`; `dependency-graph.json` edges and layers; Vitest coverage include; `zod` as root dev dependency | Coordinator | T1 |
| T2b | Core port types `VectorPort`, `ApprovalStore` (with `claimRun`), `Filter` and their records; `matchesFilter` | Coordinator | T2a |
| T2c | Core: answer-form approvals, coded error results and `toolError`, and no charge for a model call never sent (FR-I4, FR-I5, FR-I6, FR-B7) | Coordinator | T2b |
| T2d | Core: `RunOptions.model` (the core half of FR-AU5) | Coordinator | T2c |
| T3 | `@lugos/testing`: `seededRandom`, `hashEmbedder`, `memoryVectorPort`, the shared filter predicate, `vectorPortContract`, `approvalStoreContract`, `redactHeaders` (FR-AU6; contract halves of FR-R6, FR-H7) | Worker A | T2b |
| T4 | Provider authentication (FR-AU1 to FR-AU5), fixing `lugos-4u0` | Worker B | T2d |
| T5 | `@lugos/tools` (FR-TL1 to FR-TL6) | Worker C | T2c |
| T6 | `@lugos/rag` (FR-R1 to FR-R6) | Worker D | T3 |
| T7 | `@lugos/hitl` (FR-H1 to FR-H7) | Worker E | T2c, T3 |
| T8 | `@lugos/evals` scorers (FR-SC1 to FR-SC4) | Worker F | T2a |
| T9 | `examples/golden-set` and `runGoldenSet` (FR-SC5) | Coordinator | T5, T6, T8 |
| T10 | Root README and glossary sync; set **Status:** `in exit`, so `check-criteria` enforces M2; independent judge; milestone exit | Coordinator | T4 to T9 |

## Way of working

- **One milestone at a time.** Each milestone ends with a short report to the maintainer: evidence for every exit criterion, what changed in the design, and the next milestone.
- **Test first.** Observe red before green, and keep commits small.
- **Write ADRs** for every open design question when you reach it.
- **Keep `README.md` truthful.** When a feature ships, update its section. When a design changes, change the README in the same commit.
