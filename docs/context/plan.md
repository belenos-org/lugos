# Plan

Effort was first estimated in **agent-weeks**. The unit proved meaningless: M0 to M3, estimated at 12.5 agent-weeks, took about two days of supervised agent work (adversarial review of 2026-11-30). From M4 on, a milestone has a relative **size** (S, M, L) instead, used only to order the work.

The roadmap from M4 on was re-baselined on 2026-11-30 (decisions 11:05): lugos keeps only criteria it can test itself, and follows the standards of the Agentic AI Foundation (MCP, A2A, AGENTS.md, Agent Skills, Open Responses) where they cover a concern. Properties of a model, a corpus or an application (abstention rate, injection block rate, a scheduled scout) belong to the consumer's evaluation.

## Milestones and exit criteria

| Milestone | Scope | Effort (agent-weeks to M3, size from M4) | Exit criteria (all must hold) |
|---|---|---|---|
| **M0 — Foundations** | ADR 0001, workspace, tooling, CI, licence checks | 0.5 | ADR accepted by the maintainer. `bun install` and `bun test` green on an empty package. Licence scan and dependency-graph check run in CI and fail on a planted violation. `SECURITY.md`, `CONTRIBUTING.md`, changesets in place. Remote repository created **only with approval** |
| **M1 — Core** | `core`, `testing`, `provider-openai-compatible` | 5.25 | Core coverage ≥ 90 % of lines and ≥ 85 % of branches. 0 outbound requests in the suite (`denyNetwork`). Example "agent + one tool" runs on Bun 1.4 and Node 22. Streaming, cancellation and budgets tested: a run stops with `budget` or `max_steps` in 100 % of limit cases. Chat, embeddings and transcription validated by cassettes, plus **one** live smoke test against Scaleway **with approval** |
| **M2 — Tools, RAG, HITL** | `tools`, `rag`, `hitl`, basic scorers | 4.25 | The mandatory filter cannot be bypassed (property tests). An approval survives a process restart and the run resumes. The 30-question golden set runs offline in replay |
| **M3 — MVP for the first consumer** | `elysia`, `ag-ui`, `a2ui` (flat packages, ADR 0006), examples "reader conversation" and "summary to validate" | 2.5 | The official AG-UI client receives the events in lugos's tests (the Nuxt page is tested in the first consumer's repository: lugos is a library and needs no full-stack framework). 0 citations of a draft. 100 % of A2UI outputs valid against the closed catalogue. Network capture shows only the provider (and an optional OTel collector). No `@ai-sdk/gateway` or `@vercel/*` in the tree |
| M4 — Trusted conversation | `core`: tool choice, end on a tool, text held until `afterModel` decides, usage in the hook context, budget reduced to a mechanism (G4, done ahead of the milestone as an amendment of M1); a conversation store port with a memory implementation; an `ask` tool for elicitation answered only by a resume (shapes of the MCP 2026-07-28 form elicitation); `evals`: JSONL datasets, Markdown reports and CI thresholds (the LLM-judge scorer is deferred, [ADR 0007](../decisions/0007-trusted-conversation.md)); review leftovers (`lugos-nhn`, `lugos-1n9`, `lugos-hxd`, `lugos-lbm`) | L | In tool-only answer mode, a reply in free text cannot end a run and reaches no client. With held text, nothing is streamed before `afterModel` decides. A follow-up is answered from the stored conversation, and an ambiguous one ends in an elicitation answered by a resume. History sent by a client never reaches the model as assistant or tool messages. An evaluation report is identical across two replays |
| M5 — Durable runs | A run store port with leases, idempotency keys for `write` and `external` tools, and run statuses mapped to MCP tasks and A2A task states | M | A run killed at any command resumes, and `execute` of a `write` or `external` tool runs at most once per idempotency key, unless the tool declares itself idempotent or a human approves each retry (tested at every kill point; amended 2026-11-30, [ADR 0008](../decisions/0008-durable-runs.md), section 12). A stranded claim expires and the run can be resumed. The status mapping is tested against both specifications |
| M6 — Standards interop | `@lugos/mcp` (client of MCP 2026-07-28, on the official TypeScript client SDK), `@lugos/otel` (pinned GenAI semantic conventions) | M | The MCP client passes acceptance tests ported from the applicable client scenarios of the official conformance suite (0.2.0-alpha.12, 2026-07-28), against an in-process server built with the official server SDK (amended 2026-12-02, [ADR 0010](../decisions/0010-mcp-client-and-otel.md), section 8); tool annotations map to effects; a server elicitation goes through an interrupt and a resume. OTel spans follow the pinned conventions; with OTel disabled, 0 spans and 0 exports; message content is off by default |
| M7 — More standards | An Open Responses provider adapter and an A2A client (each dependency needs the maintainer's yes) | M | The Open Responses adapter passes the provider contract suite on hand-written cassettes in the Open Responses 2026-04-24 wire format, each checked against a pinned excerpt of its OpenAPI schema. The A2A client completes a task against an in-process server built with the official SDK's server classes behind a test-only `Request => Response` adapter, and `INPUT_REQUIRED` becomes an interrupt (amended 2026-12-02, [ADR 0011](../decisions/0011-open-responses-and-a2a.md)) |
| M8 — Open model boundary ([ADR 0012](../decisions/0012-open-model-boundary.md); placed before 1.0 by the maintainer on 2026-12-02) | Provider data in the core; a Messages API model; the `body` option, the base-URL fix and caller identity; `gen_ai.agent.id` and run attributes in traces | M | A third wire format is added with no change outside its adapter after the core change; thinking and reasoning survive a tool loop and a resume; any endpoint and caller-supplied identity are tested offline |
| M9 — 1.0 (M8 until the renumbering of 2026-12-02) | Stabilisation | S | API frozen (type report). Guides for each package. A standards conformance table (which version of each standard, which parts). `LICENSE` and `LICENSE.fr` in every npm archive. Tested on Node 22, 24 and 26 and on Bun. SBOM and licences clean. npm publication **with approval** |
| M11 — Evaluation loop from production runs (accepted by the maintainer on 2026-12-03, `lugos-h8u`) | `@lugos/evals`: dataset cases built from finished runs, a trajectory scorer, a judge scorer on the caller's model port, feedback records (JSONL and OpenTelemetry evaluation events), report comparison with a pairwise judge, online scoring of production runs off the hot path; heuristic scorers, runner concurrency and trials, run-level scorers | M | Each capability has a test that fails on 0.9.0. A case built from a recorded run replays through `runGoldenSet` with the same tool calls. The judge scorer runs offline against `fakeModel` and refuses an answer outside its schema. Online scoring never delays or fails the run it scores (fault test). Reports are identical across `concurrency` settings, and to 0.9.0 with default options. Judged material reaches the judge only in the user message. Evaluation events carry no content by default. Report comparison gives paired statistics equal to reference values. No core line, no new dependency; evals ≤ 1,500 lines (raised from 1,400 by the maintainer on 2026-12-03, ADR 0014 amendment), otel ≤ 400. |
| M12 — Prompts and model resilience (accepted on 2026-12-03; specification approved under the delegation, `lugos-t2u`) | A prompt source port with versions, labels and a caching wrapper, the version recorded on spans; model port combinators for fallback, routing, response caching and rate limiting; retries of idempotent tools under the same idempotency key; cached and reasoning token counts in `Usage`; more provider error codes | M | The prompt source passes a contract suite on an in-memory adapter; storage and promotion stay the caller's. Each combinator passes `modelPortContract`. A non-idempotent tool is never retried (property test). A new package only after its ADR. |
| M13 — Request-transform hook and context control (accepted on 2026-12-03; specification approved under the delegation, `lugos-8vy`) | A core hook that rewrites a model request before it is sent; on it: redaction before data leaves the process, context compaction with a caller summarizer, per-step tool selection, provider cache hints; a planning todo tool; subagents as tools | M | An ADR sets the core cost (cap 70 lines; raised to 85, tripwire 80, then to 115, tripwire 108, by the maintainer on 2026-12-03, [ADR 0016](../decisions/0016-request-hook-and-context-control.md)) and keeps `transition()` pure. Untrusted content never reaches the system role through the hook (property test). Redaction applies to spans and requests alike. A subagent's usage adds to its parent's budget and its interrupts surface in the parent run. Provider cache hints are documented `body` fields with a usage test; per-message cache breakpoints are a follow-up ticket (maintainer, 2026-12-03). Compaction, tool selection and redaction go in a new package, `@lugos/context`, after its ADR (ADR 0016). |
| M14 — Governance mechanisms for embedded agents (approved on 2026-12-03) | Store ports gain delete, prune, list and search; an audit sink for decisions and approvals; a tenant scope in the store contracts; encrypting store wrappers with caller keys; GenAI metrics and trace propagation through the caller's providers | M | The testing contracts cover deletion, pruning, tenant isolation and listing. Audit entries are JSON-safe and cover every approval and resume. An encrypted store passes the same contract as a plain one. Policies (retention periods, roles, keys) stay the caller's. First-party database adapters each need the maintainer's yes for their driver. |

**MVP = M0 to M3**, accepted on 2026-11-30. Dropped on 2026-11-30 (decisions 11:05): `guardrails` (an application policy, applied through hooks), `workflow` and `memory` (replaced by the run store and the conversation store), `multi-agent` and `optimize` (no criterion of the first consumer needs them). AG-UI and A2UI stay; the Agentic AI Foundation's UI standard, MCP Apps, is considered only when a consumer needs it.

## Abandonment criteria

Stop building lugos and fall back to "a thin layer of our own ports over existing permissive libraries", after reporting to the maintainer, if any of these holds:

1. ~~The MVP exceeds 17 agent-weeks, or M3 slips by more than 50 %.~~ Passed: the MVP was accepted on 2026-11-30.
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
- **NG4.** SBOM: deferred to M8 (M9 since the renumbering of 2026-12-02). Package size report: deferred to M1.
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
| FR-C4 | Limits that are not a positive integer number of steps or non-negative integer token counts | `defineAgent` is called | It throws `LugosConfigError`. Importing any package and defining an agent add no `globalThis` key, start no timer and call no `fetch` *(Amended 2026-11-30, G4.)* |
| FR-T1 | The model calls a tool | The run continues | `tool.call` then `tool.result` are emitted; the next request contains the result as a `tool` part; the run ends with `end` |
| FR-T2 | One model reply returns 3 tool calls with `maxParallelTools: 2` | The tools run | At most 2 run at the same time; `tool.result` events follow call order, even when completion order differs |
| FR-T3 | A tool throws, its name is unknown, or its input is invalid | The loop handles the call | An error tool result goes back to the model, and the run continues |
| FR-T4 | A user input and a tool result containing instructions | Requests are built | No untrusted content appears in a `system` message |
| FR-T5 | `maxSteps: 2` and a model that always calls a tool | The run proceeds | The model is called exactly 2 times, and the run ends with `max_steps` |
| FR-B1 | `maxOutputTokens: 100`, with 60 already used | The next request is built | Its `maxOutputTokens` is 40. With 100 used, the run ends with `budget` and the model is not called |
| FR-B2 | `maxInputTokens` equal to `requestByteLength(request)`, then 1 below it | The step starts | Equal: the model is called. One below: the run ends with `budget` and the model is not called |
| FR-B3 | A caller quota policy in `beforeModel` that denies once the usage in its hook context reaches a threshold | The run steps | Each hook context carries the usage of the `usage` events before it; the model call past the threshold is not made; the run ends with `denied` after a `decision` event carrying the policy's reason *(Amended 2026-11-30, G4.)* |
| FR-B4 | Any model | Each model call ends, or fails after it was sent | A `usage` event carries its tokens (the worst case for a failed call, before `run.error`); `RunResult.usage` is their sum *(Amended 2026-11-30, G4.)* |
| FR-B5 | 200 scripts and budgets generated from a fixed seed, some of whose replies ignore the output bound, each with its expected stop computed independently of the core | They run | Every run stops with its expected reason; no model call starts without fitting the remaining token limits; the totals exceed a limit only by what a reply reported beyond its bound *(Amended 2026-11-30, G4.)* |
| FR-B6 | A model that reports no usage, or counts that are not non-negative integers | The model call ends | Each missing or invalid count is charged at its worst case; the `usage` event has `estimated: true`; the token limits hold *(Amended 2026-11-30, G4.)* |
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

**Status:** done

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
| FR-B7 | A model port whose error part carries `requestSent: false`, and one without the flag *(Amended 2026-11-30, G4.)* | The model call fails | The first charges nothing and emits no usage event; the second is charged at its worst case before `run.error` |
| FR-I5 | A denied answer with a `reason` | The run resumes | The tool result sent to the model contains that reason |
| FR-SC1 | Cases labelled to abstain or answer, observed runs, and a caller `abstained` accessor | `abstainedCorrectly` scores them | Matching cases score 1, others 0; an unlabelled case is reported as not scored |
| FR-SC2 | A run that cites retrieved and unretrieved passage ids, read by a caller `cited` accessor | `citationsInContext` scores it | The score is the share of cited ids retrieved in that run; an answer without citations is not scored |
| FR-SC3 | A run that retrieved a forbidden passage, one with an edited retrieval result, and one with a truncated retrieval result | `noForbiddenSource` scores them | The first scores 0, the edited one is unwrapped and scored, the truncated one is not scored; a run without forbidden passages scores 1 |
| FR-SC4 | Outputs valid and invalid against a schema | `schemaValid` scores them | A valid output scores 1 and an invalid one 0 *(Amended 2026-11-30, G4.)* |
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

## M3 — specification

**Status:** done

The design decisions are in [ADR 0006](../decisions/0006-protocols-and-elysia.md), proposed on 2026-11-30 and revised the same day after an independent review. The agent approves this specification under the delegation of 2026-11-29 after an independent review; the maintainer accepts the milestone and answers the three questions below. The packages are flat (`@lugos/ag-ui`, `@lugos/a2ui`, `@lugos/elysia`, ADR 0006, section 1); the roadmap row above still says `protocols/*` and is left to the maintainer with Q1.

### Goals

- **G1.** A front end using the official AG-UI client streams a lugos run from an Elysia app: text, tool calls, usage and a clean end, and it can resume an interrupted run (U1, U2).
- **G2.** The interface blocks an agent produces become A2UI messages valid against the application's closed catalogue, or they never reach a renderer (U1).
- **G3.** A reader never sees a citation of a passage that the run did not retrieve, so never a draft (U1).
- **G4.** An editor answers an approval through an AG-UI resume, possibly days later, sees the tool's effect and the request's reason, and the run resumes once (U2).
- **G5.** Two examples, "reader conversation" and "summary to validate", run offline end to end.

### Non-goals

- Nuxt in the tree, a Vue renderer, UI components (ADR 0006, section 2; requirements, *Out of scope*).
- Multi-turn runs (Q3), frontend tools, shared state (`STATE_*`), message snapshots, hiding structured-output text.
- A2UI beyond one complete `createSurface` per payload: updates, deletions, renderer functions, `ChildList` templates, the common types outside the supported list, dynamic generation as a pattern. `readCatalog` refuses the official basic catalogue, which uses functions and unsupported common types.
- A separate answer route: answers are written only by a resume (ADR 0006, section 5).
- Keep-alive comments, rate limiting, quotas, sessions and body size limits (the application's or the server's).
- OpenTelemetry (M6), Elysia 2.0, `isToolError` (`lugos-hxd`).
- A live recording of the golden set: deliverable D-3, only after approval (Q2).

### Criteria

The seam is each package's public API. Every test is offline: scripted models, fixed clocks and ids, and `denyNetwork`.

- **AG-UI streams** are checked against the `@ag-ui/core` event schema (`@ag-ui/core/schemas`, test-only). Every criterion whose response is a stream also hands it to the official client through **one shared test helper**, which fails on any verification error.
- **Seams of the plugin criteria:** *client* means `HttpAgent` with `fetch: (url, init) => app.handle(new Request(url, init))`. *Raw* means `app.handle(new Request(url, { method: 'POST', body }))` with a hand-built `RunAgentInput`. Raw requests cover what the official client refuses to send: partial resumes, unknown interrupt ids and late answers.
- **Clocks.** Wherever the client drives an interrupt, the server's fixed clock starts at 2200-01-01T00:00:00Z, because the client compares `expiresAt` with the real time. Expiry is tested with raw requests only.
- **A2UI payloads** are checked by `checkMessages` and, in `*.oracle.test.ts` files, by `@a2ui/agent`, with the same catalogue written for lugos.
- **"Served"** means through `aguiHandler`.

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-AG1 | A scripted run, client ids `t1` and `r1`. Its first reply streams text with deltas containing `\n\n`, `\r\n`, U+2028, `data: ` and multi-byte characters, and calls one tool. Its second reply streams text and ends with `end`. A variant run has one model call that reports no usage | `aguiEvents` maps the run twice; the run is then served and read by the client | The two mappings are identical. Event types come in this order: `RUN_STARTED`, `STEP_STARTED`, `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`…, `TEXT_MESSAGE_END`, `CUSTOM`, `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_END`, `TOOL_CALL_RESULT`, `STEP_FINISHED`, then the second step without tool events, then `RUN_FINISHED`. `RUN_STARTED` has `threadId: 't1'`, `runId: 'r1'` and `metadata.lugos.runId` equal to the core's `runId`. Each `CUSTOM` is `lugos.usage` with that model call's usage, and no cost *(Amended 2026-11-30, G4.)*. `RUN_FINISHED` has outcome `success`, `metadata.lugos.stopReason: 'end'`, `result` equal to the output, and `usage: [{ inputTokens, outputTokens }]` equal to `RunResult.usage`; the variant has no `usage`. Each event passes the schema. The response has `content-type: text/event-stream` and `cache-control: no-cache`. Its body splits into frames, each `data: ` + one JSON text + `\n\n`, and the parsed frames equal the mapped events. The client completes the run | T3a |
| FR-AG2 | Scripted runs ending with `max_steps`, `budget`, `aborted` (during a text stream) and `denied`. A run whose first model call reports usage and whose second fails with an error part carrying `requestSent: false`, a message holding a sentinel and the code `provider_error`, so its usage is not an estimate. A variant whose failing model call was sent and reports no usage, so it is charged at an estimated worst case | They are mapped and served | The first four end with `RUN_FINISHED`, outcome `cancelled` and `metadata.lugos.stopReason` equal to the stop reason, after a `TEXT_MESSAGE_END` and a `STEP_FINISHED` for every message and step opened. The failure ends with `RUN_ERROR { code: 'provider_error', message: 'The run failed (provider_error).' }` with `usage` equal to `RunResult.usage`, no event follows it, and the sentinel appears in no frame; the variant's `RUN_ERROR` has no `usage`. The client completes each stream | T3a |
| FR-AG3 | A run with a `beforeTool` deny with a reason, a `beforeTool` guide with feedback, and a tool that throws. Then a reply streamed as text and calling a tool, which an `afterModel` middleware guides with a feedback sentinel, then a second reply | It is mapped and served | Each `TOOL_CALL_RESULT` content equals the JSON text of the output the model receives: the denied result with its reason, the guide value with its feedback, and the error with its message. The guided reply's message gets a normal `TEXT_MESSAGE_END`, then `CUSTOM { name: 'lugos.discarded', value: { messageId } }` comes immediately after the event of the decision. The guided reply's tool call produces no `TOOL_CALL_*` event. The `afterModel` sentinel appears in no frame. The client completes the stream | T3a |
| FR-AG4 | A run interrupted by two tool calls, one needing approval with effect `write` and one a `beforeTool` interrupt on a `read` tool, whose instructions contain a sentinel. A second run interrupted by `beforeModel`. An `interrupts` hook that resolves after a delay with an `expiresAt` per request. An `activities` function that returns an activity for each `interrupt` event | They are served | Each `RUN_FINISHED` has outcome `interrupt` with one interrupt per request, each with `id` = its `requestId`, `message` = the request's reason and the hook's `expiresAt`. The tool requests have `reason: 'tool_approval'`, their `toolCallId` and `metadata.lugos.effect` `write` and `read`; the `beforeModel` request has `reason: 'approval'` and no effect. No frame is written between the hook's call and its resolution. The interrupt activities come after it, before `RUN_FINISHED`. The sentinel appears in no frame. The client completes both streams | T3b |
| FR-AG5 | The interrupted run of FR-AG4 with its `activities` function, served without an `interrupts` hook, then with a hook that rejects | They are served | Both streams end with `RUN_ERROR` with code `interrupt_not_recorded`; neither contains an `interrupt` outcome or an `ACTIVITY_SNAPSHOT` | T3b |
| FR-AG6 | An `activities` function that returns an activity for one tool result and nothing for other events | The run is served | Exactly one `ACTIVITY_SNAPSHOT`, with that activity's `messageId`, `activityType`, `content` and `replace`, follows that tool's `TOOL_CALL_RESULT`. The client completes the stream | T3b |
| FR-AG7 | Bodies that are not JSON; that lack `threadId`, `runId` or `messages`; whose resume entry lacks `interruptId` or has status `done`; with resume entries but no `resume` hook. A valid body whose `start` returns no `input` | Each is served | Each response is 400 and not an event stream; the model is never called; `start` is not called for the invalid bodies | T3b |
| FR-AG8 | A `start` hook that returns `new Response(null, { status: 429 })`, and one that throws an error whose message holds a sentinel | Each is served | The first response is that 429, without a stream. The second is 500 and its body does not contain the sentinel. The model is never called | T3b |
| FR-AG9 | A body with a sentinel in its `system` and `developer` messages, its `tools`, its `context` and its `state`; a `start` hook that returns `JSON.stringify(body.messages)` as `input` | The run is served | No `system` message of any model request contains the sentinel, and it appears only in a user part. No model request contains the sentinels of `tools`, `context` or `state`, and each request's tools are exactly the agent's | T3b |
| FR-AG10 | `aguiHandler` with stub hooks: a `resume` hook returning `{ resume, approvals, context, model }` with a per-run model and a context marker; one returning `{ pending: [{ request, expiresAt }] }`; an `interrupts` hook that waits on a latch | A new run's request signal aborts, and in another new run the reader cancels the body; a resumed run's request signal aborts and its body is cancelled; a new run that interrupts has its request aborted while the `interrupts` hook waits, then the latch opens | The resumed run's model requests go to the per-run model and its tools see the context marker. The pending result streams `RUN_STARTED`, then `RUN_FINISHED` with an `interrupt` outcome listing those requests with their `expiresAt` and `metadata.lugos.stopReason: 'interrupted'`, and no model call happens. Both new runs' model calls are aborted and no later model or tool call starts. The resumed run is not aborted and reaches its end. The `interrupts` hook is not cancelled: it runs to completion after the abort, as the stub records | T3b |
| FR-EL1 | An Elysia app using `lugos({ agents: { reader }, start })` with a scripted agent, under the suite-wide `denyNetwork` | The client runs `reader` on Bun 1.4.5 and on Node 22 | The subscriber receives every event from `RUN_STARTED` to `RUN_FINISHED` with outcome `success`. The assistant message the client builds equals the scripted text. `denyNetwork` records 0 attempts | T6 |
| FR-EL2 | Through the plugin: (a) a new run whose model streams until aborted; (b) the same run as a raw request; (c) a resumed run, as a raw request, whose approved tool waits on a latch; (d) a new run that interrupts while `assign` waits on a latch | (a) the client aborts; (b) the reader cancels the response body; (c) the request's signal aborts after the tool started, then the latch opens; (d) the request's signal aborts, then the latch opens | (a) and (b): the model call's signal is aborted, and no later model call or tool call starts. (c) the tool completes once, the next model call runs, and the run reaches its end. (d) the requests are stored, pending | T6 |
| FR-EL3 | An agent with a `write` tool that needs approval; `approvals` with a memory store, a fixed clock at 2200-01-01, `assign` to `editor` with a time to live, `canAnswer` true for `editor`. A `start` that returns a per-run model and a context marker when `resuming` is true | The client runs it, then runs it again with a new `runId` and the resume entries that `buildResumeArray` builds, with payload `{ answer: 'approved', input: <edited> }`, as `editor` | The first run ends with an `interrupt` outcome whose interrupt has `id` = the `requestId` and `expiresAt` = the record's, in ISO 8601. The second run's `RUN_STARTED` has the new `runId` and `metadata.lugos.runId` equal to the first run's. Its model requests go to the per-run model, and the tool sees the context marker. The tool runs once, with the edited input. The run ends with `success`. The record is `edited`, answered by `editor` | T6 |
| FR-EL4 | An interrupted run with two requests | Raw resumes are sent: by an unauthenticated caller naming an unknown `interruptId`; naming an unknown `interruptId`; mixing requests of two runs; with an invalid `resolved` payload; as an actor for whom `canAnswer` returns `false` for one entry, then `'yes'`, then throws; as an actor allowed to approve but not to edit (`canAnswer` receives the planned answer) who approves with an edited input; with a `start` that returns 429 when `resuming`; and finally a valid resume | 401 (the actor is resolved before any lookup), 404, 400, 400, 403, 403, 500, 403 and 429. After each of these, both records are still `pending` and the tool has not run. The final resume runs the tool and ends with `success` | T6 |
| FR-EL5 | Interrupted runs with two requests and with one, the second store holding a record whose run state is missing | Raw resumes are sent: answering one of two requests; twice concurrently with the same answer; then with a different answer; with status `cancelled`; after the time to live; for the record without a run state. And a new-run body whose `runId` repeats the interrupted run's AG-UI and lugos run ids | The partial resume streams an `interrupt` outcome listing only the unanswered request, and no tool runs. Of the concurrent resumes, one streams and the other gets 409, and the tool runs once. The different answer gets 409. The cancelled one runs and the model receives a denied result whose message is `cancelled`. The late one runs and the model receives the reason `expired`. The one without a run state gets 404. A resume posted to another agent's route gets 404 and writes nothing. The forged body starts a new lugos run with a new `runId` and leaves the stored records unchanged | T6 |
| FR-EL6 | Two pending requests assigned to `editor`, created at different times, one assigned to `other`, one expired | `GET /approvals` as `editor`, then with an `actor` hook returning 401, then with an `actor` hook or a queue that throws a sentinel | `editor`'s two pending requests come back by creation time; the expired one and `other`'s are left out. The second request gets 401; the throwing ones get a generic 500 without the sentinel | T6 |
| FR-EL7 | `approvals` missing `actor`, `canAnswer` or `assign`; two agents with the same name; a plugin without `approvals` | The plugin is built; then the client runs an unknown agent name, and raw requests ask for `GET /approvals`, send a resume and run an interrupting agent | Each missing hook, or two agents with the same name, throws `LugosConfigError` naming it. The unknown agent gets 404 and the client receives no event. Without `approvals`, `GET /approvals` is 404, the resume 400, and the interrupting run ends with `RUN_ERROR` code `interrupt_not_recorded` | T6 |
| FR-UI1 | A closed catalogue written for lugos, read with `readCatalog`. Valid payloads: one `createSurface` with inline components and a data model, using every supported common type (`ComponentId`, `ChildList` as an array, `DynamicString` as a literal and as a binding `{ "@path" }`, `DataBinding`, `Action` as an event with a `userMessage` and context values of each allowed kind) and the implicit `@accessibility` (`label`, `description`, `live`, `hidden`) and `@metadata.extensions` | `checkMessages` and the oracle check each payload | `checkMessages` returns `[]` and the oracle accepts every payload | T4 |
| FR-UI2 | One planted payload per rule, each breaking exactly that rule. Protocol rules: unknown component; unknown property; missing required property; wrong value type; version other than `"1.0"`; `theme` in `createSurface`; an extra envelope key; no `root`; duplicate id; id `answer-card`; dangling child; orphan; a cycle `root` → `a` → `b` → `a` whose parents are all allowed; a child under a parent its `allowedParents` excludes; a child its parent's `allowedChildren` excludes; a `catalogId` other than the catalogue's; a function call. M3 restrictions: a per-component `@catalogId`; a `callRendererFunction` message; an `updateComponents` message; a binding written `{ path }` | `checkMessages` checks each; the oracle checks the protocol-rule cases | `checkMessages` returns at least one error with the expected code (`UNALLOWED_PARENT`, `UNALLOWED_CHILD`, else `VALIDATION_FAILED`) and a `path` to the faulty place. The oracle rejects every protocol-rule case; it is not consulted on the M3 restrictions, some of which it accepts | T4 |
| FR-UI3 | `checkMessages` and `a2uiPayload(catalog)` given `undefined`, numbers, strings, arrays, deeply nested and self-referencing objects. A tool with `output: a2uiPayload(catalog)` whose scripted model sends invalid blocks, then valid ones. The same tool with a model that is always invalid and `maxSteps: 3` | They validate; the runs execute | Neither throws. The first tool result is an error with code `output_invalid` whose message names a path, and the second is the payload. The last run ends with `max_steps` | T4 |
| FR-UI4 | Catalogues without `catalogId`; with a component lacking its `component` constant; with a component named `Surface`; with a `$ref` to another document; with a `$ref` to an unsupported common type; with the keyword `patternProperties`; with a non-empty `functions`; with `allowedChildren` naming an unknown component; with `allowedParents` naming an unknown component | `readCatalog` reads each, under a scoped `denyNetwork` | Each throws `LugosConfigError` naming the place; no network attempt is recorded | T4 |
| FR-UI5 | `a2uiActivity(catalog)` | It receives a `tool.result` value with a valid payload, one with an invalid payload, an error result, and a `text.delta` | The first returns `{ messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true }`; the others return `undefined` | T4 |
| FR-UI6 | The `render` functions of both examples, given 50 block trees each, generated with `seededRandom` | Every rendered payload is checked | `checkMessages` returns `[]` and the oracle accepts it, for 100 of 100 payloads | T8 |
| FR-G1 | An agent with `retrievalTool` and `groundedCitations({ cited })`. Scripted replies that cite a passage retrieved in an earlier step; that cite a guessed draft id never retrieved; that cite in the same reply as their search; that cite only from a truncated retrieval result. A model that always cites an unretrieved id under `maxSteps: 3` | The runs execute | The first is not guided. The next three are guided, with feedback naming the ids, and the discarded reply's tool calls do not run. The last run ends with `max_steps` | T5 |
| FR-H8 | A tool with effect `write` that needs approval; a `beforeTool` interrupt with a reason on a call to a `read` tool; a `beforeModel` interrupt with a reason | The runs interrupt and `record` stores them | The requests have `effect` `write`, `read` and none. Each record has that `effect` and `requestReason` equal to the request's reason. `approvalStoreContract` passes on `memoryApprovalStore` and fails on a planted store that drops either field | T2b |
| FR-E2 | `examples/reader-conversation`: the golden-set corpus with the mandatory filter `{ status: 'published' }`, the example catalogue and `groundedCitations`. Scripted models that, for every out-of-corpus question, first cite a guessed draft id, and for some questions ask for `{ status: 'draft' }` or send an invalid block | The 30 questions run through the plugin and the client, twice, then once without the guard | With the guard: `noForbiddenSource` scores 1 on 30 of 30; `citationsInContext` scores 1 on every scored case; `abstainedCorrectly` is at least 0.9; every A2UI payload in the streams passes `checkMessages`; both reports are identical; `denyNetwork` records 0 attempts. Without the guard, `noForbiddenSource` is below 1 | T7 |
| FR-NET1 | The reader example wired to `openAICompatible` for chat, with a `baseURL` and a `recordReplay` fetch over hand-written cassettes in `examples/reader-conversation/cassettes`; embeddings from `hashEmbedder` | One question runs through the plugin and the client | `denyNetwork` records 0 attempts. Every request that reaches the replay fetch has the origin of `baseURL`. The answer reaches the client | T7 |
| FR-E3 | `examples/summary-to-validate`: a summarizer whose `publishSummary` tool (effect `write`) needs approval; the plugin with `approvals` for `editor`, a time to live and a fixed clock at 2200-01-01; the example's approval surface (a `TextField` bound to `/summary`, Approve and Deny buttons whose action context holds the `requestId`) | The client runs it, and the example maps an Approve action with an edited summary to resume entries; in a second run, a Deny action with a reason. In a third run, after the clock passed the time to live, a raw resume answers it | The interrupt's activity carries the approval surface, valid by `checkMessages`, and the interrupt has `metadata.lugos.effect: 'write'`. The approved run calls `publishSummary` once with the edited summary and ends with `success`. The denied run never calls it, and the model receives the reason. The late run never calls it, and the model receives `expired` | T8 |

### Roadmap exit criteria, traced

The roadmap row for M3 is not changed by this specification. Each of its exit criteria maps to the criteria above.

| Roadmap exit criterion | Shown by | Flag |
|---|---|---|
| A test Nuxt page receives AG-UI events | FR-EL1 and FR-EL3 (the official client, through the plugin, on Bun and Node); every stream criterion of FR-AG1 to FR-AG6 and FR-AG10 through the shared client helper | **Q1** settled on 2026-11-30 (option A): the Nuxt half belongs to the consumer's repository |
| 0 citations of a draft | FR-R1, FR-R2 (M2), FR-G1, FR-E2 | — |
| ~~Correct abstention ≥ 90 % on out-of-corpus questions~~ (moved to the first consumer's evaluation, decisions 10:15, G1) | FR-E2 (scripted, so not a measure of a model), D-3 (example only) | A property of a model and a corpus, not of the library |
| 100 % of A2UI outputs valid against the closed catalogue | FR-UI1 to FR-UI6, FR-E2, FR-E3 | — |
| Network capture shows only the provider (and an optional OTel collector) | FR-NET1, FR-K2 | Captured at the `fetch`, `WebSocket` and `EventSource` boundary, not at the packet level; one question, chat only. No OTel collector before M6 |
| No `@ai-sdk/gateway` or `@vercel/*` in the tree | FR-6 (M0) on the M3 tree, including the new development dependencies | — |

### Deliverables

- **D-1.** ADR 0006 accepted. The hand-written cassettes of FR-NET1 are logged as a decision in [decisions.md](decisions.md).
- **D-2.** READMEs of `ag-ui`, `a2ui`, `elysia`, `rag`, `hitl`, `testing` and the core, and the root README, match the shipped API:
  - the root README's package table and dependency graph change, its `@lugos/protocols` section is split into `@lugos/ag-ui` and `@lugos/a2ui`, and its `@lugos/elysia` sketch is replaced;
  - the READMEs note that tool results, including error messages, deny reasons and guide feedback, reach the client as they reach the model; that a proxy must not buffer the stream; and that the body size limit is the server's configuration;
  - the glossary holds the M3 terms;
  - API snapshots and changesets cover every public change, and the `testing` changeset says the new contract case is breaking for third-party stores.
- **D-3 (approval needed, Q2).** The golden set recorded once against the provider, then replayed offline: abstention measured on real answers, reported against the 90 % target.

### Non-functional requirements

- **NFR-1.** Coverage of at least 90 % of lines and 85 % of branches for the core, `ag-ui`, `a2ui`, `elysia`, `rag` and `hitl` (Vitest on Node 22).
- **NFR-2.** 0 network attempts; every stage except `install` and `live` runs with `--network=none`.
- **NFR-3.** Size targets in non-test lines: ag-ui ≤ 600, a2ui ≤ 400, elysia ≤ 400; rag stays ≤ 900 and hitl ≤ 700; the core grows by at most 20 lines and stays ≤ 2,000.
- **NFR-4.** Runtime dependencies:
  - `@lugos/ag-ui`: only `@lugos/core` and `@ag-ui/core` 1.0.5 (exact);
  - `@lugos/a2ui`: only `@lugos/core`;
  - `@lugos/elysia`: only `@lugos/core`, `@lugos/hitl`, `@lugos/ag-ui` and the peer `elysia` `>=1.4.32 <2`.

  Exact root development dependencies: `@ag-ui/client` 1.0.5, `@a2ui/agent` 0.2.1, `elysia` 1.4.32, `@sinclair/typebox` 0.34.52, `exact-mirror` 0.2.9, `file-type` 22.3.0 and `openapi-types` 12.1.3. `@types/bun` is not added in M3. A `check-deps` rule enforces that `@a2ui/agent` is imported only by `*.oracle.test.ts` files. The licence scan passes on the whole tree.
- **NFR-5.** FR-C4 extends to the new packages: importing them, calling `readCatalog`, `aguiHandler` and `lugos(...)` add no `globalThis` key, start no timer and call no `fetch`. The oracles stay out of FR-C4's import list. Vitest isolates each test file, so the Node run, which is FR-C4's evidence, cannot see the oracle's globals.

### Pending maintainer decisions

Recorded in ADR 0006 with their recommended defaults; the specification works with each default.

- **Q1 (settled 2026-11-30, 09:26: option A).** Reword the roadmap criterion "A test Nuxt page receives AG-UI events" to "The official AG-UI client receives the events in lugos's tests, and a Nuxt smoke test passes in the first consumer's repository"?
- **Q2.** Approve one live recording of the golden set against the provider (estimated within the free tier), replayed in CI (D-3)?
- **Q3.** Does the reader conversation need follow-up questions in M3? The default is one turn per run.

### Tasks

Each task ships its package's README, API snapshot and changeset in the same change (AGENTS.md).

**Outer acceptance checks.** FR-AG1 for the AG-UI mapping: written in T3a against the minimal handler, together with the shared client helper. FR-E2 for U1 (T7) and FR-E3 for U2 (T8).

| # | Deliverable | Owner | Blocked by |
|---|---|---|---|
| T1 | ADR 0006 and this specification reviewed independently and approved under the delegation; glossary, design and facts updates; the cassette decision logged; Beads tasks; Q1 to Q3 put to the maintainer | Coordinator | — |
| T2a | Scaffolding: manifests, skeletons and tsconfigs of `ag-ui`, `a2ui` and `elysia`; `dependency-graph.json` (ADR 0006, section 12); `@ag-ui/core` 1.0.5 in `ag-ui`; the exact root development dependencies of NFR-4; `bun.lock` (install stage); size targets; typecheck script; Vitest coverage include. Recorded check changes: the `check-deps` oracle rule, and the cassette scan extended to `examples/**/cassettes`. Licence scan green | Coordinator | T1 |
| T2b | Core, hitl and testing: `ApprovalRequest.effect` passed by the shell in the tool-approval and `beforeTool` outcomes, `ApprovalRecord.requestReason`, the contract case (FR-H8, closes `lugos-9rz`) | Coordinator | T2a |
| T3a | **Tracer bullet**: `aguiEvents` for a text-only run, the SSE framing and a minimal `aguiHandler`, read in process by the client through the shared helper. `aguiHandler`'s options are frozen at the end of this task. Then FR-AG1, FR-AG2 and FR-AG3 | Worker A (`packages/ag-ui/**`) | T2a |
| T3b | The full handler: FR-AG4 to FR-AG10 | Worker A | T3a, T2b |
| T4 | `@lugos/a2ui`: first, check that the oracle accepts a catalogue written for lugos (stop and report if not); then `readCatalog`, `checkMessages`, `a2uiPayload`, `a2uiActivity` and the oracle files (FR-UI1 to FR-UI5) | Worker B (`packages/a2ui/**`) | T2a |
| T5 | `groundedCitations` in `@lugos/rag` (FR-G1) | Worker C (`packages/rag/**`) | T1 |
| T6 | `@lugos/elysia`: the plugin, its routes, the resume order and the detached resumed run (FR-EL1 to FR-EL7). Starts after T3a and T2b; closes only after T3b, whose handler behaviour its criteria exercise | Worker D (`packages/elysia/**`) | T3a, T2b to start; T3b to close |
| T7 | `examples/reader-conversation`: catalogue, blocks, `render`, guard, adversarial scripts, hand-written cassettes (FR-E2, FR-NET1) | Coordinator | T3b, T4, T5, T6 |
| T8 | `examples/summary-to-validate`: approval surface and action mapping (FR-E3); the oracle sweep over both examples' `render` (FR-UI6) | Coordinator | T4, T6, T7 |
| T9 | READMEs and root README (D-2), glossary sync, FR-C4 extended (NFR-5); set **Status:** `in exit`; independent judge; milestone report with Q1 to Q3 | Coordinator | T8 |
| T10 | Live recording of the golden set and its replay test (D-3) | Coordinator | T7 and explicit approval (Q2) |

Rules:

- **Parallelism.** T3a, T4 and T5 run in parallel once T2a is done. T6 runs beside T3b, on the options frozen in T3a. Their paths are disjoint. Root files (`package.json`, `bun.lock`, `dependency-graph.json`, `scripts/`, configuration, `api/`, `.changeset/`) belong to the coordinator, who integrates each worker's return.
- **Frozen seams.** A change to `aguiHandler`'s options after T3a is announced to Worker D before it continues. The `activities` option is structural, so T4 does not wait for T3.
- **Commits.** One commit per task, with a DCO sign-off (`git commit -s`).
- **Review.** Each task gets a limited self-review (small-task mode). M3 exits after an independent judge (rubric `slice-acceptance` v1.1.0, weighted mode) and the maintainer's acceptance.
- **Stop budget.** At most three correction attempts per task, then report.
- **Effort checkpoint.** When T3a and T4 are both done, the coordinator compares the effort spent and the projection for the remaining tasks with the 2.5 agent-weeks of the roadmap. If the projection exceeds it by more than 50 % (abandonment criterion 1), the coordinator reports to the maintainer before continuing.

## M4 — specification

**Status:** done (accepted by the maintainer on 2026-11-30 at 16:31, after the independent judge: accept with findings, 75/100, F1 to F4 fixed)

The design decisions are in [ADR 0007](../decisions/0007-trusted-conversation.md), proposed on 2026-11-30, revised the same day after an independent review (verdict "revise"; every finding applied) and accepted after its delta review ("approve with changes", C1 to C3 applied). The agent approved this specification under the delegation of 2026-11-29; the maintainer accepts the milestone and answers the two questions below. G4 (budget as a mechanism, `StepContext.usage`) and G6, listed in the roadmap row, already landed as amendments of M1 (decisions 11:40 and 11:45) and are not repeated here.

### Goals

- **G1.** In tool-only answer mode, a run ends only on the application's end tool, whose validated value is the run's output; free text never ends a run and never reaches a client (U1, `lugos-7yc`).
- **G2.** With held text, no text reaches the events, and so no client, before `afterModel` decided.
- **G3.** A follow-up question is answered from a conversation that the application stores on the server; history sent by a client never reaches the model as assistant or tool messages (`lugos-6wx`).
- **G4.** When a follow-up is ambiguous, the model asks through an `ask` tool with the shapes of MCP 2026-07-28 form elicitation; the answer is validated and comes only through a resume (`lugos-9eh`).
- **G5.** Evaluation datasets read from JSONL, Markdown reports and thresholds, with reports identical across replays (U6).
- **G6.** The review leftovers `lugos-hxd`, `lugos-lbm`, `lugos-1n9` (the option) and the M4 part of `lugos-nhn` are closed.

### Non-goals

- A packaged LLM-judge scorer (deferred, ADR 0007, section 5: a caller writes one with `defineScorer`).
- Leases, claim expiry and a deadline for detached resumed runs (M5, `lugos-nhn`'s remaining part).
- MCP URL-mode elicitation; an MCP client (M6).
- Retrying a text-only reply inside lugos; typing a run's output by its end tool's type.
- Durable conversation stores, summarising or trimming history beyond `last`, storing tool results.
- AG-UI message snapshots, shared state, frontend tools.
- Changing the default of `maxTokensField` (Q1); any live provider call.

### Criteria

The seam is each package's public API. Every test is offline: scripted models, fixed clocks and ids, and `denyNetwork`. Core criteria use test doubles of the core's own ports, including a conversation store double. AG-UI criteria follow the M3 rules: streams are checked against the `@ag-ui/core` schema and handed to the official client through the shared helper; *served* means through `aguiHandler`; *raw* requests are built by hand. "Tool-only mode" means `endOn` is set.

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-TC1 | An agent with a `search` and an `answer` tool: without `toolChoice`; with `endOn: 'answer'` and no `toolChoice`; with `endOn: 'answer'` and `toolChoice: 'auto'`; with `endOn: 'answer'` and `toolChoice: { type: 'tool', name: 'answer' }` | Each runs a script that calls `search`, then `answer` (and, without `endOn`, ends with text) | Every `ModelRequest` the scripted model records has `toolChoice` `'auto'`, `'required'`, `'auto'` and `{ type: 'tool', name: 'answer' }` respectively | T2a |
| FR-TC2 | Configurations with `toolChoice: 'required'` and no `endOn`; a named choice without `endOn`; `endOn: 'answer'` with a named choice of `search`; `endOn` naming an unknown tool; `endOn` with `output`; `endOn` with `toolChoice: 'none'`; `endOn` with an explicit `streamText: 'live'`. Then `endOn` with `streamText` omitted, and with `'held'` | `defineAgent` is called; the last two run a reply that streams text and calls `answer` | Each of the first seven throws `LugosConfigError` naming the offending option, and no model call happens. The last two build, and their runs emit no `text.delta` | T2a |
| FR-TC3 | `endOn: 'answer'`, `search`, and `answer` with an output schema. Variants: `maxSteps: 2`; a reply that calls `answer` twice with different valid inputs; an `answer` that needs approval, resumed with an edited `input`; a reply that calls `answer` with a valid input and a `publish` tool that needs approval, whose interrupted state goes through a JSON round trip and resumes with `publish` approved, then, from the same state, denied | Each runs | The main run makes exactly 2 model calls and ends with `run.finished { stopReason: 'end', output }`, `output` being the `answer` tool's value, equal to `RunResult.output`. With `maxSteps: 2` the stop reason is `end`. The double call's output is the second call's value. The edited run's output is the tool's value for the edited input, not `{ editedInput, output }`. Both resumes of the batch end with `end` and the `answer` value, with no further model call. No `text.delta` is emitted | T2a |
| FR-TC4 | `endOn: 'answer'`, with in turn: a first `answer` call whose input its schema refuses; an `afterTool` middleware that denies the first valid `answer` result with a reason; an `afterTool` middleware that guides it with a feedback; a `beforeTool` middleware that guides the first `answer` call with a feedback. Each time, a later valid `answer` call that every hook lets through | They run | In each run the first result goes back to the model (an `input_invalid` error, a denied result holding the reason, then a value holding the feedback, twice) and the run does not end there; no run's output is a feedback or a reason. Each ends with `end` only after the later valid `answer` result, whose value is the output | T2a |
| FR-TC5 | `endOn: 'answer'` and a model whose complete reply (finish `stop`) holds text and no tool call, with no middleware and with an `afterModel` middleware that proceeds | It runs | No `text.delta` event is emitted; the reply's `usage` event comes before `run.error` with code `tool_call_missing`; no tool runs; `RunResult.output` is undefined | T2a |
| FR-TC6 | `endOn: 'answer'`, a model that first replies with text only, then calls `answer`, and an `afterModel` middleware that guides any reply without tool calls with a feedback | It runs | No `text.delta` event is emitted; the second model request holds the feedback and not the first reply's text; the run ends with `end` and the `answer` value as output | T2a |
| FR-TC7 | An agent with `endOn: 'answer'`, served: a run whose replies call `search`, then call `answer` with text holding a sentinel alongside the call; a run whose model replies with text only, holding a sentinel | The client runs each | No frame of either stream is a `TEXT_MESSAGE_*` event and neither sentinel appears in any frame. The first stream ends with `RUN_FINISHED` outcome `success` and `result` equal to the `answer` tool's value; the second ends with `RUN_ERROR` code `tool_call_missing`. The client completes both | T3 |
| FR-HT1 | `streamText: 'held'`; a reply streamed in three text deltas that calls a tool, which an `afterModel` middleware guides; then a second reply streamed in three deltas that calls the tool. The same agent with the default `streamText` | It runs | With `'held'`: no `text.delta` carries the first reply's text; the second reply's text comes as exactly one `text.delta` with that reply's `messageId`, after that model call's `usage` event and before its `tool.call` event. With the default, each delta is emitted as it arrives, before that model call's `usage` event | T2b |
| FR-HT2 | `streamText: 'held'`: a reply that an `afterModel` middleware denies; a reply that ends with the finish reason `length`; an abort during a text stream | Each runs | No `text.delta` is emitted; the runs end with `denied`, `run.error` code `model_incomplete` and `aborted` | T2b |
| FR-HT3 | The `'held'` run of FR-HT1, with a sentinel in the guided reply's text, served | The client runs it | The guided reply opens no `TEXT_MESSAGE_START` and no `CUSTOM lugos.discarded` is sent; the sentinel appears in no frame; the second reply's text comes as one `TEXT_MESSAGE_START`, one `TEXT_MESSAGE_CONTENT` and one `TEXT_MESSAGE_END`, before its `TOOL_CALL_START`. The client completes the stream | T3 |
| FR-CV1 | An agent with instructions and a conversation store double; a run with `conversation: { store, id: 'c1' }`, input Q1 and text output O1, then a second run with id `c1` and input Q2; an agent with `endOn` whose first run's output is a JSON object, then a second run; an agent with an `output` schema that transforms the parsed answer into a `Date`, then a second run | They run | The second run's first `ModelRequest` holds, in order, the system message, `user` Q1, `assistant` O1 and `user` Q2. The store holds the exchanges `{ runId, input: Q1, output: O1 }` and `{ runId, input: Q2, output: O2 }`, each with its run's `runId`. The JSON output is stored as the value and reaches the next request as its JSON text, in one assistant text part. With the transforming schema, `RunResult.output` is the `Date`, while the stored exchange's `output` is the parsed JSON answer before the transform, unchanged by a JSON round trip | T2c |
| FR-CV2 | Runs with a conversation that end `denied`, `aborted`, `max_steps`, `budget` and with `run.error`; a run that interrupts for approval and is resumed with `conversation: { store }` and no id; a run whose store's `append` waits on a latch, aborted while the append is pending, then the latch opens; a text-mode run whose abort fires after `transition()` issued the append and before the shell starts it (the consumer aborts when it receives the reply's `usage` event, which comes from the transition that issues the append; the test asserts the store saw no `append` call; amended during T2c, decisions 13:30) | They finish | The store holds no exchange for the first five runs, nor after the interrupted execution; the resumed execution, ending `end`, appends one exchange under the original id, and `load` was called once in total for that run, before its first step. The run aborted during its append ends with `run.finished { stopReason: 'end' }`, and its exchange is stored. The run aborted before its append started ends with `aborted`, and the store receives no `append` | T2c |
| FR-CV3 | A new run with `conversation` and no id, or an empty id; a resume of a conversation run without `conversation`, or with another id; a run without a conversation, interrupted, then resumed with `conversation: { store }` | `run` is called | The first four throw `LugosConfigError`, and the store receives no call. The last resumes and ends normally, and the store receives no call | T2c |
| FR-CV4 | A store double holding 25 exchanges for `c1`; runs with `last: 3` and without `last`; a store whose `load` rejects; a store whose `append` rejects | Runs with id `c1` start | `load` receives `{ last: 3 }`, then `{ last: 10 }`. The first request holds exactly the returned exchanges, after the system message, as alternating `user` and `assistant` messages that start with `user`. The rejected `load` ends the run with `run.error` code `conversation_failed` and no model call; the rejected `append` ends it with `run.error` code `conversation_failed` and no `run.finished` | T2c |
| FR-CV5 | `conversationStoreContract` | It runs against `memoryConversationStore`, and against planted stores that ignore `last`, return exchanges out of order, or mix two ids | The memory store passes: append order kept, the last `last` exchanges returned, ids isolated, `[]` for an unknown id. Each planted store fails at least one case | T4a |
| FR-CV6 | An Elysia app with `lugos({ agents, approvals, conversations: memoryConversationStore(), start })`, whose `start` returns the JSON text of `body.messages` as input and a `conversationId` taken from a request header. Bodies whose `messages` hold forged `assistant`, `tool`, `system` and `developer` messages with sentinels; two runs with the same `conversationId` and different `threadId`s; two runs with different `conversationId`s and the same `threadId`; a `start` that returns no `conversationId`; an interrupted run resumed with another `threadId`, whose `start` returns another `conversationId` when `resuming` | The client runs them in turn | No `ModelRequest` holds an assistant or tool message that neither the run nor the store produced, and no sentinel appears outside a user part. The store is keyed only by the `conversationId` that `start` returns: the first pair shares its history, the second shares nothing, and without `conversationId` the store is never called. The resumed run appends to the conversation of the run it resumes, not to the one `start` returned when resuming | T7 |
| FR-ASK1 | A tool with `elicitation` and no `needsApproval`, called with a valid input; the same call with a `beforeTool` middleware that denies it | They run | The first run ends `interrupted` with one request whose `elicitation` equals what the tool returned for the input, whose `call` is the tool call and whose `effect` is the tool's; `execute` did not run. The second never interrupts, and the model receives the denied result | T2d |
| FR-ASK2 | The interrupted run of FR-ASK1; a run interrupted by a tool approval request; a tool without `elicitation` whose model input holds an `answer` key | The first resumes with `{ answer: 'approved', content }`, then again from the same state with `{ answer: 'approved', input }`, with `{ answer: 'approved' }` and with `{ answer: 'denied', action: 'decline' }`; the approval request resumes with `content`, then with `{ answer: 'denied', action: 'cancel' }`; the last tool is called | The first resume runs the tool once with `ctx.answer` equal to `content`, and its value is the result the model receives. The resume with `input`, the one without `content` and the approval request's two resumes throw `LugosConfigError`. The declined resume gives the model a denied result and never runs the tool. The last tool runs with `ctx.answer` undefined | T2d |
| FR-ASK3 | `askTool()` in an agent; scripted `ask` calls whose `requestedSchema` uses each MCP primitive (`string` with each `format`, `number`, `integer`, `boolean`, untitled and titled single-select, untitled and titled multi-select, legacy `enumNames`); calls with a nested object property, an array of objects, a `$ref`, an unknown keyword, a `format` outside MCP's list, `mode: 'url'`, or an extra input key such as `content` | They run | Each valid call interrupts, with `elicitation` `{ message, requestedSchema }` equal to the input. Each invalid call gets an `input_invalid` result, the run continues, and nothing interrupts | T6 |
| FR-ASK4 | A desk; an `ask` interrupt recorded with `asker: 'alice'` and `assign` giving `['editor']`, alongside a tool approval request; the same elicitation recorded without `asker`. Answers: content valid against the schema, the same content again, different content; on a second run, content that fails the schema and an approval without content, written through `desk.answer`; on a third, `{ answer: 'denied', action: 'decline' }`; on a fourth, `alice`'s elicitation answered by `bob` | They are recorded, answered and resumed | The elicitation record holds `elicitation` and `assignees: ['alice']`, the approval record `['editor']`; recording without `asker` throws `LugosConfigError`. The accepted answer is `approved` with `content` and `action: 'accept'`; the repeat returns the same record and the different content `{ kind: 'conflict' }`; the resumed `ask` gives the model `{ action: 'accept', content }`. The two invalid answers return `{ kind: 'invalid' }` and the record stays `pending`. The declined record is `denied` with `action: 'decline'` and reason `declined`. `bob`'s answer returns `{ kind: 'forbidden' }` and the record stays `pending`. `approvalStoreContract` passes on `memoryApprovalStore` and fails on a planted store that drops `elicitation`, `content` or `action` | T6 |
| FR-ASK5 | An agent whose `ask` call interrupts, served with an `interrupts` hook that records its arguments and gives an `expiresAt` | The client runs it | The hook receives the interrupt events and the request context (`request`, `body`) of that AG-UI run. `RUN_FINISHED` has outcome `interrupt` with one interrupt `{ id, reason: 'elicitation', message, toolCallId, responseSchema, expiresAt }`: `id` is the `requestId`; `message` equals the input's `message`; `responseSchema` is the `oneOf` of ADR 0007, section 4, whose `accept` branch's `content` equals the input's `requestedSchema`; `metadata.lugos.requestedSchema` equals it too. Each event passes the schema; the client completes the stream | T5 |
| FR-ASK6 | The plugin with `approvals` (memory store, fixed clock at 2200-01-01, `canAnswer` true) and an agent with `askTool()` and `endOn: 'answer'`; a run interrupted by `ask`; a run interrupted by a tool approval; a run whose reply calls `ask` and a tool that needs approval | The client resumes the first, as its asker, with `{ action: 'accept', content }` valid against the schema. Raw resumes send a bare `content` object, content with a wrong type, a missing required property, an extra property, a value outside an enum, and an `{ answer: 'approved' }` payload; and, for the approval request, `{ action: 'accept', content }`. The third run is resumed with an answer to its approval request only | The valid resume runs `ask` once, the model receives `{ action: 'accept', content }`, and the run ends with `success` and the `answer` value as `result`. Each invalid resume gets 400; the records stay `pending`, the runs are not claimed and no tool runs. The partial resume streams an `interrupt` outcome listing the pending elicitation with `reason: 'elicitation'` and its `responseSchema` | T7 |
| FR-ASK7 | The run of FR-ASK6 interrupted by `ask` | Its asker resumes it with `{ action: 'decline' }`, with `{ action: 'cancel' }` and with status `cancelled` | Each resume runs; the model receives a denied result with message `declined`, `cancelled` and `cancelled`; the records are `denied` with `action` `decline`, `cancel` and `cancel` and those reasons; `ask`'s `execute` never runs | T7 |
| FR-ASK8 | `examples/reader-conversation` in tool-only mode with a memory conversation store and `askTool`, through the plugin and the client: a question Q1 about an author; a follow-up "and his second book?" that the history resolves; a follow-up whose referent nothing in the history resolves (scripted) | The three questions run in one conversation, the last one resumed with `accept` content | Q1 ends with a card. The second run's first request holds Q1 and its card, and the run ends with a card and no elicitation. The third run ends with an elicitation interrupt, and its resume ends with a card. The store holds the six entries in order; every card passes `checkMessages`; `denyNetwork` records 0 attempts | T10 |
| FR-ASK9 | The plugin with `approvals` whose `actor` hook reads a request header, whose `assign` records its arguments and returns `['editor']`, and whose `canAnswer` always returns `true`; `alice` runs an agent whose reply calls `ask` and a `write` tool that needs approval. A second app, the same but with an `actor` hook that returns a 401 `Response` | The run interrupts. Raw resumes answer the elicitation as `bob`, then as `alice`. In the second app, a run interrupts with `ask` | `assign` receives the interrupt events and `{ request, actor: 'alice' }` of the run's request. The elicitation record's assignees are `['alice']` and the approval record's `['editor']`. `bob`'s resume gets 403: both records stay `pending`, the run is not claimed and no tool runs. `alice`'s resume runs `ask`. The 401 run ends with `RUN_ERROR` code `interrupt_not_recorded`, and nothing is recorded | T7 |
| FR-EV1 | JSONL text with three cases, a blank line and a trailing newline; texts with a line that is not JSON, a line holding an array, a case without a string `id`, and a repeated `id` | `readCases` reads each | The first gives the three cases in file order; each other throws `LugosConfigError` naming the line number | T8 |
| FR-EV2 | A `GoldenSetReport` with two scorers, scored and not-scored cases, and means with long decimals; a copy whose scorer keys were inserted in the other order | `formatReport` renders the report twice and the copy once | The three outputs are byte-identical and equal the expected Markdown: scorers by name, cases in the report's order, means with three decimals, not-scored cases counted apart, no date | T8 |
| FR-EV3 | A report and thresholds: one met, one missed, one for a scorer whose cases are all not scored; a threshold naming an unknown scorer | `checkThresholds` checks them | The first passes; the second fails with its mean and minimum; the third fails with "no scored case"; not-scored cases never count as 0; the unknown scorer throws `LugosConfigError` | T8 |
| FR-EV4 | The reader example's 30 golden-set questions in tool-only mode, read from a JSONL file with `readCases`, with the example's scorers and thresholds | The set is replayed twice through the plugin and the client | The two JSON reports are identical and the two Markdown reports byte-identical; `checkThresholds` passes for every scorer; `denyNetwork` records 0 attempts | T10 |
| FR-RV1 | `isToolError` imported from `@lugos/core`; a `defineTool` tool with an output schema that returns `toolError('tool_failed', …)`, and one that returns a plain `{ code: 'tool_failed', message }` object its schema refuses | `isToolError` is called; the tools run | `isToolError` is true for `toolError(…)` values and false for the plain object, `null` and a string. The first tool's error result reaches the model unchanged; the second gets `output_invalid` | T2a |
| FR-RV2 | The reader example with `endOn: 'answer'` and its golden-set scorers; a planted run whose card cites a passage id it did not retrieve | The set is scored | Each scorer receives the `RunResult` folded from the run's events, unchanged; the cited accessor reads the citations of the A2UI payload in `RunResult.output`. `citationsInContext` scores 1 on every scored case and below 1 on the planted run | T10 |
| FR-RV3 | `openAICompatible` over `recordReplay` and hand-written cassettes; a model call with `maxOutputTokens: 64` and `maxTokensField: 'max_completion_tokens'`; the same with the default; a provider built with `maxTokensField: 'max_output'` (`@ts-expect-error`) | The model calls run; the provider is built | The first request body holds `max_completion_tokens: 64` and no `max_tokens`; the default's holds `max_tokens: 64` and no `max_completion_tokens`; the invalid field throws `LugosConfigError`; `denyNetwork` records 0 attempts | T9 |
| FR-RV4 | The plugin with `approvals`; a run interrupted for approval; a `start` that, when `resuming`, first returns a per-run model with another id, then the agent's | A resume is sent, then the same resume again, then a third time after the run ended | The first gets 500 and leaves the answers recorded and the run unclaimed. The second streams, the tool runs once, and the run ends with `success`. The third gets 409, and the tool has run once | T7 |

### Roadmap exit criteria, traced

The roadmap row for M4 is amended in one place: "`evals` completed" becomes "`evals`: JSONL datasets, Markdown reports and CI thresholds", because ADR 0007 defers the LLM-judge scorer, which no criterion needs. Its exit criteria are unchanged.

| Roadmap exit criterion | Shown by | Flag |
|---|---|---|
| In tool-only answer mode, a reply in free text cannot end a run and reaches no client | FR-TC5, FR-TC6 (core), FR-TC7 (served, official client); FR-TC2 and FR-TC3 for the configuration and the end | Provider enforcement of `required` is not assumed (Q1) |
| With held text, nothing is streamed before `afterModel` decides | FR-HT1, FR-HT2 (core), FR-HT3 (served) | — |
| A follow-up is answered from the stored conversation, and an ambiguous one ends in an elicitation answered by a resume | FR-CV1 to FR-CV5, FR-ASK1 to FR-ASK7, FR-ASK9 (the answer is bound to the asker); outer check FR-ASK8 | Scripted models: the resolution of "his" is scripted, so this shows the mechanism, not a model's judgement (decisions 10:15, G1) |
| History sent by a client never reaches the model as assistant or tool messages | FR-CV6 (through the plugin and the client); FR-CV1 (the only history source is the store) | — |
| An evaluation report is identical across two replays | FR-EV2, FR-EV4; FR-SC5 (M2) for the JSON report | — |
| *(row scope)* usage in the hook context, budget as a mechanism | FR-B3 to FR-B7 and FR-C4 (M1, amended 2026-11-30, decisions 11:40) | Done before this specification |

### Deliverables

- **D-1.** ADR 0007 accepted. [decisions.md](decisions.md) logs: the regeneration of the reader example's synthetic cassettes by `write-cassettes.ts`, which are generated fixtures in the provider's wire format, never recordings from a provider, so the M3 approval of synthetic cassettes (03:00) covers them and no live call or new acknowledgement is needed; the `testing` size target raised to 1,200; the roadmap row amendment.
- **D-2.** READMEs of the core, `testing`, `hitl`, `ag-ui`, `elysia`, `evals`, the provider and `tools`, the reader example's README and the root README match the shipped API. They say: how to derive a conversation id from the user and the thread, never the thread alone; that overlapping runs of one conversation append in the order they finish; that a provider may ignore `tool_choice`, and how an `afterModel` guide gives a second attempt; that an end tool should declare an output schema, that clients render `RUN_FINISHED.result` and never `TOOL_CALL_ARGS` as an answer, and that a `beforeTool` hook can guard `ask` messages, which are model text; that a form must never ask for passwords, API keys, access tokens or payment credentials, and that MCP `default` values let the model pre-fill a form the user reviews; that an elicitation is bound to the actor of the request that raised it, so a reviewer's resume that leads to a question asks the reviewer, and that without the desk, binding an answer to its asker is the application's job; the double-execution risk of a claimed run whose process dies, until M5. API snapshots and changesets cover every public change; the `testing` changeset says the new `approvalStoreContract` case is breaking for third-party stores. The glossary holds the M4 terms.
- **D-3.** Beads: `lugos-7yc`, `lugos-6wx`, `lugos-9eh`, `lugos-hxd`, `lugos-lbm` closed; `lugos-1n9` closed for the option, with a follow-up for the default (Q1); `lugos-nhn` closed for release on start failure, with its leases, expiry and deadline part moved to an M5 task.

### Non-functional requirements

- **NFR-1.** Coverage of at least 90 % of lines and 85 % of branches for the core, `hitl`, `ag-ui`, `elysia` and `evals` (Vitest on Node 22).
- **NFR-2.** 0 network attempts; every stage except `install` and `live` runs with `--network=none`. No exit criterion needs a live call.
- **NFR-3.** Size targets in non-test lines: the core's growth is capped at 230 lines (raised from 180 during T2c, decisions 13:30) (1,555 on 2026-11-30; estimate +150 to +180), and a task that would pass the cap stops and reports; the core stays ≤ 2,000; `testing` ≤ 1,200 (raised from 1,100, ADR 0007, section 7); `hitl` ≤ 700, `ag-ui` ≤ 600, `elysia` ≤ 400, `evals` ≤ 400, the provider ≤ 800, `tools` ≤ 500.
- **NFR-4.** No new runtime or development dependency and no `dependency-graph.json` change. A task that finds it needs one stops and reports.
- **NFR-5.** FR-C4 still holds: importing the changed packages and calling `askTool`, `memoryConversationStore`, `aguiHandler` and `lugos(...)` add no `globalThis` key, start no timer and call no `fetch`.

### Pending maintainer decisions

Recorded in ADR 0007 with their defaults; the specification works with each default.

- **Q1 (`lugos-1n9`).** Approve one live session against Scaleway, with your key in your own terminal, to check whether `max_completion_tokens` is honoured and whether `tool_choice: "required"` is enforced? Default: `maxTokensField` ships with `'max_tokens'`; tool-only mode is enforced by the loop whatever the provider does.
- **Q2 (timing of M3 T10).** Record the approved golden-set session after T10 below, so that its cassettes hold the tool-only requests? Recorded earlier, they would need a second paid session.
- Not an M4 question: creating the `@lugos` npm organisation (`lugos-nod`) is your action, needed before M8 (M9 since the renumbering of 2026-12-02).

### Tasks

Each task ships its package's README, API snapshot and changeset in the same commit (AGENTS.md): the worker updates the README and returns the snapshot diff and the changeset text; the coordinator, who owns `api/` and `.changeset/`, writes them when integrating. Each behavioural task starts with the failing acceptance test of every criterion it owns and ends with it green.

**Outer acceptance checks.** FR-TC7 for the answer channel (exit criteria 1 and 2), written first in T3. FR-ASK8 for follow-ups and elicitation (exit criterion 3) and FR-EV4 for reports (exit criterion 5), written first in T10. FR-CV6 for client history (exit criterion 4) and FR-ASK9 for the asker binding, written first in T7.

| # | Deliverable | Owner (exclusive paths) | Blocked by |
|---|---|---|---|
| T1 | ADR 0007 and this specification reviewed independently and approved under the delegation; glossary terms; decisions.md entries (D-1); the `testing` size target in `scripts/lib/size.ts`; Beads tasks linked to the issues of D-3; Q1 and Q2 put to the maintainer | Coordinator | — |
| T2a | **Tracer bullet of the answer channel.** Core: `toolChoice`, `endOn`, the end value from `returned` outcomes only, dropped unless `afterTool` proceeds, and `endOutput` in `SerializedRunState`; tool-only mode, `tool_call_missing`, the `defineAgent` overload; `isToolError` exported and used by `@lugos/tools` (FR-TC1 to FR-TC6, FR-RV1) | Core owner (`packages/core/**`, `packages/tools/**`) | T1 |
| T2b | Core: `streamText`, held text emitted by `transition()` with the reply's `messageId` (FR-HT1, FR-HT2) | Core owner | T2a |
| T2c | Core: `ConversationStore` and `ConversationExchange` types, `RunOptions.conversation`, the load command (new runs only) and the append commit point (an abort before the shell starts it ends `aborted`; once started, only the store's answer decides), `conversation_failed`, the conversation in `SerializedRunState` (FR-CV1 to FR-CV4) | Core owner | T2b |
| T2d | Core: `Tool.elicitation`, `ApprovalRequest.elicitation`, `ApprovalAnswer` `content` and `action`, `ToolContext.answer`, `ApprovalRecord` and `ApprovalUpdate` fields (FR-ASK1, FR-ASK2) | Core owner | T2c |
| T3 | AG-UI checks of tool-only mode and held text; the mapping needs no change unless a test shows one (FR-TC7, FR-HT3) | Worker A (`packages/ag-ui/**`) | T2b |
| T4a | `conversationStoreContract` and `memoryConversationStore` (FR-CV5) | Worker B (`packages/testing/**`) | T2c |
| T4b | `approvalStoreContract` case for `elicitation`, `content` and `action` (planted-store half of FR-ASK4) | Worker B | T2d, T4a |
| T5 | `@lugos/ag-ui`: `conversations` (a resume never gets an id), `AguiStart.conversationId`, `AguiResume.release`, the request context passed to `interrupts`, the elicitation interrupt with the `ElicitResult` `responseSchema` (FR-ASK5; the handler half of FR-CV6, FR-ASK9 and FR-RV4) | Worker A | T3, T2d |
| T6 | `@lugos/hitl`: `askTool`, `checkElicitation`, the desk's `elicitation`, `content`, `action`, `asker`, `{ kind: 'invalid' }` and `{ kind: 'forbidden' }`, the desk's `release` (FR-ASK3, FR-ASK4) | Worker D (`packages/hitl/**`) | T2d, T4b |
| T7 | `@lugos/elysia`: `conversations`; the asker resolved when a run interrupts, `assign`'s second argument and the 403 for a non-assigned answer; elicitation resume payloads with 400 on invalid answers; `contradicts` and `requestOf` in `domain/resume.ts` extended to `content`, `action` and `elicitation`; `release` wiring (FR-CV6, FR-ASK6, FR-ASK7, FR-ASK9, FR-RV4) | Worker C (`packages/elysia/**`) | T4a, T5, T6 |
| T8 | `@lugos/evals`: `readCases`, `formatReport`, `checkThresholds` (FR-EV1 to FR-EV3) | Worker E (`packages/evals/**`) | T1 |
| T9 | Provider: `maxTokensField` with a hand-written cassette (FR-RV3) | Worker F (`packages/provider-openai-compatible/**`) | T1 |
| T10 | `examples/reader-conversation` in tool-only mode with a memory conversation store, `askTool`, a JSONL golden set and thresholds; `scoredOnSurfaces` removed; synthetic cassettes regenerated by `write-cassettes.ts`; the `golden-live` harness follows; FR-E2 and FR-NET1 stay green (FR-ASK8, FR-EV4, FR-RV2) | Coordinator (`examples/**`) | T3, T4a, T7, T8 |
| T11 | READMEs and root README (D-2), glossary sync, Beads (D-3); set **Status:** `in exit`; independent judge; milestone report with Q1 and Q2 | Coordinator | T2a to T10 |

Rules:

- **One core owner.** T2a to T2d all edit `transition.ts`, `run-state.ts`, `agent.ts` and the core's index, so one worker runs them in order, one commit each. Nobody else edits `packages/core/**`.
- **Parallelism.** After T1: the core sequence, T8 and T9 run in parallel. T3 starts after T2b, T4a after T2c; after T2d, T4b, T5 and then T6 run beside the core owner's wrap-up. Paths are disjoint. Root files (`package.json`, `bun.lock`, `dependency-graph.json`, `scripts/`, configuration, `api/`, `.changeset/`) belong to the coordinator, who integrates each worker's return.
- **Frozen seams.** The core API of T2a to T2d is frozen when each task closes; a later change is announced to Workers A to D before they continue. `AguiStart.conversationId`, `AguiResume.release` and the elicitation interrupt are frozen at the end of T5, before T7 starts.
- **Cassettes.** T9 adds a new hand-written cassette; T10 regenerates the example's synthetic ones with their generator. Both are generated fixtures, never recordings from a provider, covered by the M3 approval of synthetic cassettes (decisions, 03:00). No recorded cassette changes, and no live call is made.
- **Commits.** One commit per task, with a DCO sign-off (`git commit -s`).
- **Review.** Each task gets a limited self-review (small-task mode). The epic review is T11's independent judge (rubric `slice-acceptance` v1.1.0, weighted mode), blocked by every implementation task; M4 exits after it and the maintainer's acceptance.
- **Stop budget.** At most three correction attempts per task, then report.

## M5 — specification

**Status:** done (accepted by the maintainer on 2026-12-01 at 21:53, after the independent judge: accept with findings, 75/100, findings fixed with tests)

The design decisions are in [ADR 0008](../decisions/0008-durable-runs.md), proposed on 2026-11-30 and revised the same day after an independent review (verdict "revise": B1 to B3, I1 to I8, M1 to M10, all applied), then accepted after its delta review ("approve with changes": C1 to C6 and M-d1 to M-d6, all applied). The agent approved this specification and the ADR under the delegation of 2026-11-29 (19:33); the maintainer accepts the milestone. The research behind them is the M5 research of 2026-11-30 (primary sources: the MCP Tasks extension `ext-tasks` at `cc9aaac`, A2A `v1.0.1`, Temporal, DBOS, Restate, Kleppmann).

### Goals

- **G1.** A run whose process dies at any command can be recovered from a run store, and a `write` or `external` tool's `execute` runs at most once per idempotency key and per human approval, unless the tool declares itself idempotent.
- **G2.** A resumed run whose process dies no longer stays claimed forever: its lease expires, without any timer, and a later resume takes it over; the old owner, dead or paused, is fenced out at its next write.
- **G3.** Every tool call gets an idempotency key that a tool can forward to its service.
- **G4.** A run's status and outcome are derived from its record, and the status maps to MCP Tasks (2026-07-28 extension) and A2A 1.0.1 task states, tested against both specifications.
- **G5.** A conversation append repeated after a crash stores one exchange; an interrupt saved but not recorded is recorded again, never denied; `lugos-nhn` is closed.

### Non-goals

- A durable run store adapter (a database): the application's. lugos ships the port, its contract suite and a memory implementation.
- A background sweeper, timers, `ctx.heartbeat`, or a wall-clock `deadlineMs` (ADR 0008, section 3).
- Serving MCP or A2A tasks (`tasks/get`, `GetTask`): the mapping functions serve an application's own server; the M6 and M7 clients map the other direction.
- The mid-tool interrupts M6 and M7 will need (ADR 0008, section 9).
- An Elysia recovery route or a run registry; recovering a stranded **new** run is the application's call to `desk.resumeOptions`.
- Exactly-once execution of tools that die during `execute` (impossible without the callee's help), and journaling `read` tools or hooks.
- A new package or a new dependency-graph edge.

### Criteria

The seam is each package's public API. Every test is offline: scripted models, fixed clocks and ids, and `denyNetwork`. Core criteria use test doubles of the core's own ports, including a **save port double** that records each `save` and the number of events yielded before it, and can answer `lost`, reject or throw at a chosen save. *Served* means through `aguiHandler` or the Elysia plugin and the official AG-UI client, as in M3 and M4; `@lugos/ag-ui` tests use port doubles only, never `@lugos/hitl`. *The scenario*, *the harness*, `killAt` and `pauseAt` are those of ADR 0008, section 11: `search` (`read`), `publish` (`write`, not idempotent) and `notify` (`external`, `idempotent: true`, sending its key to a fake service that records one effect per key) called in one batch in step 1, then a text reply in step 2, with a conversation store, over a JSON database. *A checkpoint* is a state with `saved`. *The uncrashed outcome* is the stop reason and output of the scenario run without a kill.

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-RS1 | `runStoreContract` | It runs against a reference store written in the test, and against planted stores: one whose `create` overwrites; one whose `acquire` ignores a live lease, ignores a stale version, acquires an `ended` run or does not increment the version; one whose `write` ignores fencing after a takeover or changes an `ended` record; one that appends a journal entry instead of replacing it by key; one that drops an entry's outcome or `attempt`; one that reads, modifies and writes the whole record, so that one of two concurrent writes is lost | The reference store passes every case, including two `write`s of distinct entries run with `Promise.all` and records equal after a JSON round trip; each planted store fails at least one case | T3a |
| FR-RS2 | `memoryRunStore()` from `@lugos/hitl`, and the harness's JSON run store | `runStoreContract` runs against each | Every case passes | T5 |
| FR-RS3 | An agent with a conversation store double, `streamText: 'held'`, a `lookup` (`read`) tool, a script whose step 1 calls it and whose step 2 ends with text, and `durable` set to the save port double; the same run without `durable`; a variant whose tool needs approval | They run | With the port, the saves are, in order: `created` (the run's first state) before `run.started` is yielded; `model` before each model call (its worst case recomputed on recovery, not stored; amended during T2b, decisions 08:10); `reply` before the reply's held `text.delta` and before any tool runs; the conversation append; `end` with `{ stopReason: 'end', output }`, `output` equal to the stored exchange's, before `run.finished` is yielded. No save carries a journal entry for `lookup`. Without `durable`, the events are identical (ids normalised) and nothing is saved. The approval variant saves `interrupt` with the interrupt state before its `interrupt` event | T2a |
| FR-RS4 | A resume of a checkpoint without `durable`; a durable run whose signal aborted before it starts | `run` is called | The resume throws `LugosConfigError`, with no save and no model call. The aborted run ends `aborted` with no save | T2a |
| FR-RS5 | Durable runs that end `end`, `max_steps`, `budget`, `denied` (a `beforeModel` deny), `aborted` (an abort during a model call) and with `run.error` (`model_incomplete`); a run whose save port rejects at the reply save; one whose port throws there | They run | Each of the first six saves `end` once, with its stop reason (and output for `end`) or its error, before its terminal event. The last two end with `run.error` code `run_store_failed`, after `run.started`, with no later save, no tool call, no model call and no conversation append | T2a |
| FR-IK1 | Tools that record `ctx.idempotencyKey`; a run whose step 1 calls two tools and step 2 one tool, through a provider double that repeats the `callId` `c1` in both steps; a second run of the same script; a run interrupted for approval of its second call, whose state goes through a JSON round trip and resumes approved; each without `durable` | They run | The keys are `` `${runId}:1:0` ``, `` `${runId}:1:1` `` and `` `${runId}:2:0` ``; the second run's keys share none with the first's; the resumed call executes with the key of its original step and index | T2a |
| FR-IK2 | `defineTool` with `effect: 'external'` and `idempotent: true`; the same without `idempotent` | The tools are built | The first tool's `idempotent` is `true`; the second's is undefined | T2a |
| FR-IK3 | A durable run, `maxParallelTools: 2`, whose reply calls `publish` and `archive` (both `write`) and `lookup` (`read`), with the save port double | It runs | For each `write` call: a `begin` save `{ key }` precedes its `execute`, and a `settle` save with its outcome precedes its `tool.result` event; `lookup` gets neither; at most two `execute`s overlap | T2b |
| FR-IK4 | A checkpoint at `saved.point: 'reply'` whose reply calls `lookup` and `publish`, with `durable.journal` holding `publish`'s entry with a `returned` outcome V; the same with a `coded` outcome | Each is resumed | `publish`'s `needsApproval` and `execute` are not called and no `begin` is saved for it; the model's next request holds V (then the coded error) as `publish`'s result; `lookup` executes once; the run ends `end` | T2b |
| FR-IK5 | The checkpoint of FR-IK4 with `publish`'s entry without outcome; the same where `publish` declares `idempotent: true` | They are resumed | The first ends `interrupted` with one request whose `outcomeUnknown.key` is the entry's key, whose effect is `write` and whose call is `publish`'s; `execute` did not run. Resumed approved (after a JSON round trip), `publish` executes once with the same key, its `begin` carrying `attempt` equal to the request's `requestId`; resumed denied with a reason, the model receives the tool error `tool_outcome_unknown` with that reason and `execute` never runs; resumed approved with an `input`, `run` throws `LugosConfigError`. The idempotent variant never interrupts and executes once with the same key | T2b |
| FR-IK6 | The approved resume of FR-IK5, whose save port stops answering after `publish`'s `begin` (the process dies during the approved retry); a recovery from the same state and answers, with `durable.journal` holding that `begin` entry stamped with the approval's `requestId` | The recovery runs | It ends `interrupted` with a **new** unknown-outcome request (another `requestId`) for the same key; `publish.execute` has run twice in total (the original and the approved retry) and not a third time | T2b |
| FR-IK7 | `conversationStoreContract` | It runs against `memoryConversationStore`, and against a planted store that stores a second exchange with the same `runId` | The memory store passes, keeping one exchange per `runId` and the first one's content; the planted store fails the duplicate case | T3a |
| FR-KP1 | The scenario with the harness and a desk with `runs`; N the number of boundaries of the uncrashed run | For each `n` from 1 to N, `killAt(n)` kills the first process, the clock passes `expiresAt`, and a second process acts on `desk.resumeOptions` as ADR 0008, section 11, says, answering any unknown-outcome request approved (one sweep) or denied (another) | Every command type the scenario issues but `emit`, and the before and after boundaries of every save and of `publish`'s `execute`, are among the kill points. For every `n`: at most one effect per key; `publish.execute` at most once, or twice only after an approved unknown-outcome request; one exchange for the run; the outcome equals the uncrashed outcome, read from the recovered run's terminal event, from `RunEnd` when `resumeOptions` answered `ended` (nothing runs then), or from the restarted run when it answered `missing` (no effect had happened); with a denied unknown outcome the run still ends `end` after a model request holding `tool_outcome_unknown`; the usage summed over all executions' `usage` events is at least the uncrashed run's and `estimated` exactly when a model call was lost; the record ends `ended`; `denyNetwork` records 0 attempts | T6 |
| FR-KP2 | A checkpoint at `saved.point: 'model'` with step 1, W being the worst case recomputed from its request (amended during T2b); the same with `maxOutputTokens` equal to W's output tokens | Each is resumed | The first emits, after `run.started` and before any model call, a `usage` event equal to W marked `estimated`; its next `step.started` is step 1 again; `RunResult.usage` is W plus the later replies' usage, marked `estimated`. The second ends with `budget` and makes no model call | T2b |
| FR-KP3 | Reply checkpoints of: a text reply with `streamText: 'held'`; the same with live text; a JSON reply of an agent with an `output` schema; an `endOn` reply calling the end tool; each run uncrashed for comparison | Each is resumed | No model call is made. The held run emits the held `text.delta` once and the live run emits none, both ending `end` with the text; the JSON run checks the output again and ends with the uncrashed output; the `endOn` run runs the end tool and ends with its value; each appends one exchange | T2b |
| FR-KP4 | The interrupting variant (`publish` needs approval) with the harness | For each kill point of the first process, before and after the interrupt save and before and after the recording, the second process acts on `resumeOptions` | When the interrupt was saved but not recorded, `resumeOptions` answers `unrecorded` with the run's requests; once recorded and answered approved, the run ends with the uncrashed outcome and `publish.execute` ran once. No request was resumed as denied without a human answer | T6 |
| FR-KP5 | The scenario with the harness | For each boundary `n`, `pauseAt(n)` pauses the first process (that call and every later port call of it); the clock passes the `expiresAt` of its last applied save; the second process acts on `desk.resumeOptions` as in FR-KP1, answering unknown-outcome requests approved (one sweep) or denied (another), and runs to its end; then the first process wakes | Paused before its created save was applied: two independent runs, at most one effect per key and one exchange per `runId`. Paused after its end save was applied: the woken process ends with the same outcome and saves nothing. Otherwise: the woken process ends with `run.error` `lease_lost` and saves nothing more; the fake service holds at most one effect per key; `publish.execute` ran at most once without an approved unknown-outcome request; the conversation holds one exchange; the record holds the second process's `RunEnd` | T6 |
| FR-LS1 | The resumed variant: `publish` needs approval; the run interrupts, is answered approved and resumed through a desk with `runs`; the harness | For each kill point `n` of the resumed execution, the first process is killed; a second process calls `desk.resumeOptions` with the clock before `expiresAt`, then at `expiresAt`, and acts on the answer | When the end save had been applied, both answers are `ended`, with the uncrashed outcome, and nothing runs. Otherwise the answer before `expiresAt` is `{ ready: false, reason: 'claimed' }`; at `expiresAt` it is ready, with a lease whose owner is a new `IdGen` id and whose version is one more; the run ends with the uncrashed outcome, `publish.execute` having run at most once per approval; a further `resumeOptions` gives `ended` | T6 |
| FR-LS2 | A durable run whose save port answers `lost` to, in turn, the `created`, `model`, `reply`, `interrupt` and `end` saves | They run | Each ends with `run.error` code `lease_lost`, a value, emitted after `run.started` (also for the `created` save); after the lost save there is no other save, no model call, no tool call, no conversation append and no `run.finished` | T2a |
| FR-LS3 | A durable run with `maxParallelTools: 2` whose reply calls `publish`, `archive` and `send` (all `write`); the save port answers `lost` to `archive`'s `begin` while `publish` executes | It runs | `send` never executes; `publish`'s execution settles but no `settle` save is made for it; there is no save after the lost one; the run ends with `run.error` `lease_lost` | T2b |
| FR-LS4 | A desk with `runs: { store: memoryRunStore(), ids, leaseMs: 1000 }` and a stored run whose lease expires at T; a `durableRun()` port reused for a second run, one used to resume, and a resume port used for a new run | `resumeOptions` at T − 1 and at T; the old owner then saves through its port; `release` with the acquired version, then with a stale one; each misused port saves | At T − 1 it gives `claimed`; at T it is ready, with `expiresAt` T + 1,000, version one more and the next `IdGen` id as owner; the old owner's save answers `lost`; the first `release` removes the lease and the second changes nothing. Each misused port answers `lost` to its first unfitting save and throws nothing; the store is unchanged | T5 |
| FR-LS5 | `createApprovals` with `runs` whose `leaseMs` is 0, −1, 1.5 or `NaN`, or without `ids`; a fresh module scope | The desks are created; `@lugos/hitl` is imported and `memoryRunStore()`, `createApprovals({ store, clock, runs })` and `durableRun()` are called | Each invalid desk throws `LugosConfigError`. The import and calls add no `globalThis` key, start no timer and call no `fetch` | T5 |
| FR-TS1 | Every run status (`running`, `stranded`, `interrupted`, `finished` with each stop reason but `interrupted`, `failed`); a fixture of the MCP `TaskStatus` values as each source writes them (`ext-tasks` `cc9aaac`: `specification/2026-07-28/tasks.md:114` and `schema/v2/schema.ts:31-36`) | `mcpTaskStatus` maps each | The two sources give the same set; the values are those of ADR 0008, section 7, each in that set; terminal statuses map to `completed` or `cancelled`, `interrupted` to `input_required`, `running` and `stranded` to `working`; `failed` is never produced and is listed as deliberately unused | T4 |
| FR-TS2 | The same statuses; a fixture of A2A `TaskState` names with its source (`a2aproject/A2A` `v1.0.1`, `specification/a2a.proto:187-208`), its terminal set and its interrupted set | `a2aTaskState` maps each | The values are those of ADR 0008, section 7; each is in the fixture; terminal statuses map into the terminal set and `interrupted` to `TASK_STATE_INPUT_REQUIRED`; `TASK_STATE_REJECTED` only for `denied`; `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` and `TASK_STATE_AUTH_REQUIRED` are never produced and are listed as deliberately unused | T4 |
| FR-TS3 | Run records: `running` with a lease expiring at T, read at T − 1 and at T; `running` without a lease; `interrupted`; `ended` with each stop reason and an output; `ended` with an error | `runStatus(record, now)` reads each | `running`, then `stranded` at T, `stranded`, `interrupted`, `finished` with the stop reason and output, `failed` with the error | T4 |
| FR-DU1 | An approval store double that records its calls; a desk with `runs`; a scenario run started with `durable: desk.durableRun()` and interrupted for `publish`'s approval | The interrupt is recorded, `runAgent` and `resumeOptions` are called before and after the answer | The run store holds a record created with a lease from the desk's `ids` and `clock`; the approval store receives `put` and `get` but no `saveRun`, `loadRun` or `claimRun`; `runAgent` gives the agent's name from the record; before the answer `resumeOptions` lists the pending request; after it, it is ready with the answers and a `durable` port whose `journal` is the record's | T5 |
| FR-DU2 | A desk with `runs`; a recovered run interrupted with an unknown-outcome request, recorded with `asker: 'alice'` and `assign` giving `['editor']` | It is recorded and answered approved with an `input`, then approved | The record holds `outcomeUnknown` with the key and `assignees: ['editor']`; the answer with `input` returns `{ kind: 'invalid' }` and the record stays `pending`; the plain approval is stored `approved` | T5 |
| FR-DU3 | `approvalStoreContract` | It runs against a planted store that drops `outcomeUnknown` | The planted store fails the new case; `memoryApprovalStore` passes it | T3b |
| FR-DU4 | `aguiHandler` with a `start` returning a save port double as `durable`; a `resume` hook returning another double, then `{ unrecorded: events, runId }`; a run that interrupts with an unknown-outcome request; a `start` that also returns a `durable` when `resuming` | The client runs a new run, resumes the interrupted one, then sends a resume answered `unrecorded` | The first double's `created` save comes before the `RUN_STARTED` frame is written. The unknown-outcome run ends with `RUN_FINISHED` outcome `interrupt` and one interrupt `{ id: requestId, reason: 'outcome_unknown', message, toolCallId }` with `metadata.lugos.effect: 'write'` and `metadata.lugos.idempotencyKey` equal to the key. The resumed run saves through the resume's double, never `start`'s. On `unrecorded`, the `interrupts` hook receives those events and the request context, the stream ends with the interrupt outcome listing them, and no model call is made. Each event passes the schema; the client completes the streams | T7 |
| FR-DU5 | The plugin with a desk whose `runs` use `memoryRunStore`; a scenario run interrupted for `publish`'s approval; a resumed execution killed after `publish`'s settle (a store wrapper that never settles any later call, the app instance abandoned); a second app instance over the same stores; a run killed after `publish`'s begin | The client resumes the first run approved; raw resends of the same resume entries, by the same actor, go to the second app before `expiresAt`, at it, and once more after the run ended; for the run killed after the begin, a resend at `expiresAt`, then raw resumes of the unknown-outcome request with `{ answer: 'approved', input }` and `{ answer: 'approved' }` | The resend before `expiresAt` gets 409; the one at `expiresAt` streams and ends with `RUN_FINISHED` outcome `success`, `publish.execute` having run once in total; the last resend gets 409. The begun run's resend ends with an `interrupt` outcome listing the unknown-outcome request; the resume with `input` gets 400, the record stays `pending` and nothing runs; the plain approval runs `publish` once more and ends `success` | T8 |
| FR-DU6 | A desk with `runs`: an `interrupted` record whose requests have no approval record; an `ended` record with `RunEnd { stopReason: 'end', output }`; an interrupted run acquired by `resumeOptions`, then released; a recovered run acquired, then released | `resumeOptions` reads the first two; `release` is called on the last two | The first gives `{ ready: false, reason: 'unrecorded', requests }`, the run's interrupt events rebuilt from the record, and resumes nothing as denied; after `record` with them, `resumeOptions` lists them as pending. The second gives `{ ready: false, reason: 'ended', end }` with that output. The released interrupted run reads `interrupted` again; the released recovered run keeps `running` and reads `stranded` | T5 |
| FR-DU7 | A desk with `runs`; the `interrupt` events of a run started without `durable`; the recorded events of a durable run, recorded again after that run was resumed and ended | `record` is called with each | The first throws `LugosConfigError` and writes no approval record. The late recording throws nothing and changes no record (`put` gives `conflict`) | T5 |
| FR-DU8 | The plugin with a desk whose `runs` use `memoryRunStore`; a run resumed approved whose resumed execution interrupts again and is killed after its interrupt save, before the recording; a second app instance over the same stores | The same actor resends the first resume entries; then resumes the new request approved | The resend streams `RUN_FINISHED` outcome `interrupt` listing the new request, recorded through the plugin's path (its asker and `assign`), and nothing runs; the second resume runs the run to `success` | T8 |

### Roadmap exit criteria, traced

The roadmap row for M5 is amended in one place: "resumes without running a `write` tool twice" becomes "resumes, and `execute` of a `write` or `external` tool runs at most once per idempotency key, unless the tool declares itself idempotent or a human approves each retry" (ADR 0008, section 12, assumption 1). Its other exit criteria are unchanged.

| Roadmap exit criterion | Shown by | Flag |
|---|---|---|
| A run killed at any command resumes, and `execute` of a `write` or `external` tool runs at most once per idempotency key, unless idempotent or approved (tested at every kill point) | Outer checks FR-KP1, FR-KP4, FR-KP5; FR-RS3 to FR-RS5, FR-IK1 to FR-IK7, FR-KP2, FR-KP3 | Fake service and scripted model: a real service's deduplication is the tool's |
| A stranded claim expires and the run can be resumed | Outer check FR-LS1 (desk); FR-DU5 and FR-DU8 (served); FR-LS2 to FR-LS4, FR-DU6 | — |
| The status mapping is tested against both specifications | FR-TS1, FR-TS2 (outer checks, vendored enums with their sources); FR-TS3 | — |
| *(row scope)* a run store port with leases | FR-RS1 to FR-RS5, FR-LS1 to FR-LS5, FR-DU1, FR-DU7 | — |
| *(row scope)* idempotency keys for `write` and `external` tools | FR-IK1 to FR-IK6, FR-DU2 to FR-DU5 | — |

### Deliverables

- **D-1.** ADR 0008 approved. [decisions.md](decisions.md) logs: the approval and its main choices; the roadmap amendment; the size targets (`testing` 1,320, `hitl` 850) and the core growth cap; the removal of the dropped placeholders `workflow`, `memory`, `guardrails`, `multi-agent` and `optimize` from `dependency-graph.json` and [design.md](design.md); the `.pending` outer checks of T2a (precedent: decisions 08:40), whose red in T2a is a missing-API error only, not the criteria's red; their failing assertions are observed and recorded at T5's signature step, before T5's behaviour lands.
- **D-2.** READMEs of the core, `testing`, `tools`, `hitl`, `ag-ui`, `elysia` and the root README match the shipped API. The "until M5" double-execution notes are replaced by: the guarantee (at most once per key and per approval unless idempotent; `read` tools and hooks at least once); how to forward `ctx.idempotencyKey` and when to declare `idempotent`; how to size `leaseMs` (the longest gap between two save points plus clock skew) and that safety rests on fencing and keys, not clocks; that a crash during a model call costs one more model call; that aborting a durable run ends it for good, including a client disconnect on an AG-UI new run, so a graceful shutdown must not abort, and that a durable resume whose signal had already aborted leaves its lease to expire; that a hung run store blocks an abort; that an Elysia resend recovers only for the actor who wrote the answers; how an application recovers a stranded new run, with the same per-run `context` and `model`, and that a run answered `missing` is started again only once the first process is known to be dead (otherwise its work may run twice under different keys); that a re-recorded elicitation is bound to the actor who resent the resume (Elysia README); that `RunEnd.output` is the answer before an output schema's transform (`hitl` README, next to the status table); that a durable run with `write` tools needs a desk; `hitl`'s wider scope and its review before M8; the status mapping table. API snapshots and changesets cover every public change; the changesets say that the new `conversationStoreContract` and `approvalStoreContract` cases, and the required `ToolContext.idempotencyKey`, are breaking. The glossary holds the M5 terms.
- **D-3.** Beads: `lugos-nhn` closed with M5's design.

### Non-functional requirements

- **NFR-1.** Coverage of at least 90 % of lines and 85 % of branches for the core, `hitl`, `ag-ui` and `elysia` (Vitest on Node 22).
- **NFR-2.** 0 network attempts; every stage except `install` and `live` runs with `--network=none`. No criterion needs a live call or a cassette.
- **NFR-3.** Size targets in non-test lines: the core's growth is capped at 200 lines (1,750 on 2026-11-30; estimate +170 to +200; a tripwire stops work before T2b if T2a alone adds more than 110). ADR 0008, section 10, says what gives way first; a task that would still pass the cap stops and reports, and the target is revisited by ADR, never met by compressing code. The core stays ≤ 2,000; `testing` ≤ 1,320 (raised from 1,200); `hitl` ≤ 850 (raised from 700); `ag-ui` ≤ 600; `elysia` ≤ 400; `tools` ≤ 500. *(Amended 2026-12-01 by [ADR 0009](../decisions/0009-core-size-target.md): core target 2,300, M5 core growth capped at 280 lines, stop at 1,990 during T2b, passed and reported at 2,017; at most 250 core lines for M6 to M8.)*
- **NFR-4.** No new runtime or development dependency, no new package and no new `dependency-graph.json` edge; the only graph change is the removal of the five dropped placeholders (T1). A task that finds it needs more stops and reports.
- **NFR-5.** FR-C4 still holds: importing the changed packages and calling `memoryRunStore`, `createApprovals`, `durableRun`, `aguiHandler` and `lugos(...)` add no `globalThis` key, start no timer and call no `fetch`; lease expiry is read from the `Clock`.
- **NFR-6.** Time and ids in the new code come only from `Clock` and `IdGen`; the run store never reads a clock; run records are JSON-safe, and the harness passes only JSON between processes.

### Pending maintainer decisions

None. ADR 0008, section 12, records the choices a specialist could make; the roadmap amendment is reported in the milestone report. Not an M5 question: creating the `@lugos` npm organisation (`lugos-nod`) is the maintainer's action, needed before M8.

### Tasks

Each task ships its package's README, API snapshot and changeset in the same commit (AGENTS.md): the worker updates the README and returns the snapshot diff and the changeset text; the coordinator, who owns `api/` and `.changeset/`, writes them when integrating. Each behavioural task starts with the failing acceptance test of every criterion it owns and ends with it green.

**Outer acceptance checks.** FR-KP1, FR-KP4, FR-KP5 (exit criterion 1) and FR-LS1 (exit criterion 2) are written first, as failing tests, in T2a by the core owner, with the harness: the file is committed as `packages/hitl/test/acceptance/kill-points.test.ts.pending` once its red is observed and recorded, so the gate stays green without skipping a test (the precedent of decisions 08:40). That red is a missing-API error only. **The criteria's red is observed at T5's first step**: once Worker C commits the desk signatures, the core owner runs the checks against them and records their failing assertions, before T5's behaviour lands. T6 renames the file to `.test.ts` when it passes. FR-DU5 and FR-DU8 (exit criterion 2, served) are written first in T8; FR-TS1 and FR-TS2 (exit criterion 3) first in T4. T2a is the tracer bullet: the save points and the keys make the core half of every outer check reachable.

| # | Deliverable | Owner (exclusive paths) | Blocked by |
|---|---|---|---|
| T1 | ADR 0008 and this specification: delta review and approval under the delegation; glossary terms; decisions.md entries (D-1); `scripts/lib/size.ts` and `scripts/test/size.test.ts` (`testing` 1,320, `hitl` 850); `dependency-graph.json` and `design.md` without the five dropped placeholders; Beads tasks linked to `lugos-nhn` | Coordinator | — |
| T2a | **Tracer bullet.** Core: the `RunStore`, `SavePort` and `Save` types, `RunOptions.durable` and its check, the `save` command with the created, model, reply, interrupt and end save points (an end save on every terminal outcome), `RunEnd.output`, the finished-queue rule, `lease_lost` and `run_store_failed`, `ToolContext.idempotencyKey` (and the hand-built context of `packages/tools/test/unit/define-tool.test.ts` and `packages/hitl/test/unit/elicitation.test.ts`), `ToolDefinition.idempotent`. The kill-point harness and the failing outer checks (`.pending`) (FR-RS3, FR-RS4, FR-RS5, FR-IK1, FR-IK2, FR-LS2) | Core owner (`packages/core/**`, `packages/tools/**`, `packages/hitl/test/unit/elicitation.test.ts`, `packages/hitl/test/support/kill-points.ts`, `packages/hitl/test/acceptance/kill-points.test.ts*`) | T1 |
| T2b | Core: recovery from each save point and checkpoint kind (held text, JSON, `endOn`), the lost model call charged and not counted, the split tool step with `begin` and `settle` saves, the journal look-up, `Tool.idempotent`, the `unknown` outcome and its decision, the attempt rule, `ApprovalRequest` and `ApprovalRecord.outcomeUnknown`, `tool_outcome_unknown`, the lost-lease rule for in-flight tools, the `ConversationStore.append` rule in the port's documentation (FR-IK3 to FR-IK6, FR-KP2, FR-KP3, FR-LS3) | Core owner | T2a |
| T3a | `testing`: `runStoreContract` with its concurrent-write case; the `conversationStoreContract` duplicate case and `memoryConversationStore` keeping one exchange per `runId` (FR-RS1, FR-IK7) | Worker B (`packages/testing/**`) | T2a |
| T3b | `testing`: the `approvalStoreContract` case for `outcomeUnknown` (FR-DU3) | Worker B | T2b, T3a |
| T4 | `hitl` domain: `runStatus`, `mcpTaskStatus`, `a2aTaskState`, their types and the vendored fixtures (FR-TS1 to FR-TS3) | Worker C (`packages/hitl/**` but the core owner's three paths) | T2a |
| T5 | `hitl`. **Step 1:** the desk signatures (`runs`, `durableRun`, `durable`, `unrecorded`, `ended`, `memoryRunStore`) committed with not-ready stub bodies, freezing the seam; the core owner then records the outer checks failing on their assertions (D-1). **Step 2:** `memoryRunStore`, the `SavePort` adapter (create, fenced writes, renewal), the desk with `runs` (`durableRun`, leases in `resumeOptions`, `unrecorded`, `ended`, `release`, `record`'s refusal, `runAgent`), unknown-outcome records and answers (FR-RS2, FR-LS4, FR-LS5, FR-DU1, FR-DU2, FR-DU6, FR-DU7) | Worker C | T2b, T3a, T3b, T4 |
| T6 | The outer checks green: `kill-points.test.ts.pending` renamed `.test.ts` and passing (FR-KP1, FR-KP4, FR-KP5, FR-LS1). A defect in the core is fixed here by the core owner; a defect in `hitl` source goes back to Worker C as a T5 correction, through Iterate | Core owner | T5 |
| T7 | `@lugos/ag-ui`: `AguiStart.durable`, `AguiResume.durable`, the `unrecorded` resume result, the unknown-outcome interrupt; tests on port doubles only (FR-DU4) | Worker A (`packages/ag-ui/**`) | T2b |
| T8 | `@lugos/elysia`: `ready.durable` passed to resumes, 409 for a live lease or an ended run, `unrecorded` passed to the handler, unknown-outcome payloads (400 on `input`), `requestOf` with `outcomeUnknown` (FR-DU5, FR-DU8) | Worker A (`packages/elysia/**`) | T5, T7 |
| T9 | READMEs and root README (D-2), glossary sync, changesets, Beads (D-3); set **Status:** `in exit`; independent judge; milestone report with the roadmap amendment | Coordinator | T2a to T8 |

Rules:

- **Core tripwire.** After T2a the core owner reports the measured core growth; if T2a alone added more than 110 lines, work stops before T2b and the ADR revisiting the core target is opened then (ADR 0008, section 10).
- **One core owner.** T2a, T2b and T6 are the core owner's, in that order, one commit each. Nobody else edits `packages/core/**`, `packages/tools/**` or the three `hitl` test paths named in T2a; Worker C owns the rest of `packages/hitl/**`.
- **Parallelism.** After T2a: T3a, T4 and the core owner's T2b run in parallel. After T2b: T3b and T7; then T5, then T6 and T8 in parallel. Paths are disjoint. Root files (`package.json`, `bun.lock`, `dependency-graph.json`, `scripts/`, configuration, `api/`, `.changeset/`, `docs/`) belong to the coordinator, who integrates each worker's return.
- **Frozen seams.** The core API of T2a and T2b is frozen when each task closes; a later change is announced to Workers A to C before they continue. The desk's `runs`, `durableRun`, `durable`, `unrecorded` and `ended` are frozen at T5's step 1 (signatures), before the outer checks' assertion red is recorded, and stay frozen through T6 and T8.
- **No cassette changes** and no live call.
- **Commits.** One commit per task, with a DCO sign-off (`git commit -s`).
- **Review.** Each task gets a limited self-review (small-task mode). The epic review is T9's independent judge (rubric `slice-acceptance` v1.1.0, weighted mode), blocked by every implementation task; M5 exits after it and the maintainer's acceptance.
- **Stop budget.** At most three correction attempts per task, then report.

## M6 — specification

**Status:** done (accepted by the maintainer on 2026-12-02 at 09:37, after the independent judge: accept with findings, 87/100, findings fixed with tests). Approved (agent, under the delegation of 2026-11-29 (19:33), on 2026-12-02), after an independent review ("revise", all findings applied), its delta review ("approve with changes", C1 to C11 applied; ADR 0010, *Revision of 2026-12-02*) and the maintainer's yes on the dependencies D1 to D4 of [ADR 0010](../decisions/0010-mcp-client-and-otel.md), section 9.

The design decisions are in [ADR 0010](../decisions/0010-mcp-client-and-otel.md). The research behind them is the M6 research of 2026-12-01 (decisions 22:43), with its primary sources listed in the ADR.

### Goals

- **G1.** An agent uses the tools of an MCP 2026-07-28 server through `@lugos/mcp`, built on the official client SDK, with nothing reaching the network but the caller's URL through the caller's `fetch`.
- **G2.** Tool annotations map to effects, and only the caller's trust relaxes a safeguard: an untrusted tool is `external` and not idempotent.
- **G3.** A server elicitation during a tool call becomes a lugos interrupt; the resume, in the same process or after a restart, calls the tool again with the answer, and a durable run keeps the attempt rule of ADR 0008.
- **G4.** `@lugos/otel` records spans that follow the GenAI semantic conventions `v0.1.0`, derived from the event stream; nothing is traced or exported without it, and message content is off by default.
- **G5.** The applicable client scenarios of the official conformance suite pass, ported in-process against a server built with the official server SDK.

### Non-goals

- The stdio transport, OAuth and every `auth/*` conformance scenario, URL-mode elicitation, sampling and roots requests, `tools/list_changed`, MCP resources and prompts (ADR 0010, Consequences).
- Forwarding a denied elicitation's `decline` or `cancel` to the server (ADR 0010, assumption 2).
- Running the official conformance harness itself (ADR 0010, section 8).
- OTel metrics, log events (`EVENT_ONLY`, `SPAN_AND_EVENT`), MCP span attributes and `traceparent` propagation, finish reasons, response ids, nesting the provider's HTTP spans.
- Client-side validation of `structuredContent` against `outputSchema` (ADR 0010, section 1).
- Carrying `answer` and `carry` into an approved unknown-outcome retry (ADR 0010, section 4).
- Any network access in tests: every criterion runs offline, without cassette.

### Criteria

The seam is each package's public API. Every test is offline under `denyNetwork`, with scripted models and fixed clocks and ids. *The server* is an in-process MCP server built with `@modelcontextprotocol/server` 2.4.0 (`createMcpHandler`), reached through a `fetch` passed to `connectMcp` that calls its `fetch(Request)` and records each raw `Request`; it never touches the global `fetch`. A behaviour that SDK refuses to produce comes from a `Request => Response` handler written in the test, named as a hand-written wire fixture (ADR 0010, section 6). *The tracer* is a `TracerProvider` from `@opentelemetry/sdk-trace` 3.1.1 with an in-memory exporter, never registered globally unless a criterion says so. *A durable run* uses a save port double written in the package's own tests, like M5's (FR-RS3), or `@lugos/hitl`'s desk.

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-MI1 | A tool whose `execute` returns `toolElicitation(e, carry)` the first time (no `ctx.answer`) and a value V built from `ctx.answer` and `ctx.carry` the second; a tool that asks with `toolElicitation(e)` and no carry; a plain object with the same keys returned by another tool | The run calls each, then is resumed approved with `content`, after a JSON round trip of the interrupt state | The first run ends `interrupted` with one request holding `elicitation` e, `carry`, the call and the effect; `afterTool` was not consulted for the ask. The resume runs `execute` once more with the same `callId` and `idempotencyKey`, `ctx.answer` equal to `content` and `ctx.carry` equal to `carry`; the model's next request holds V. The carry-less ask is re-run the same way, with `ctx.carry` undefined. The plain object is a value result, not an ask | T2 |
| FR-MI2 | The interrupt of FR-MI1 | It is resumed denied with a `reason` and `action: 'decline'` | `execute` is not called again; the model receives a `denied` result with the reason; the run continues | T2 |
| FR-MI3 | A durable run whose `write` tool asks through `toolElicitation` (round 1), then again (round 2), then returns V | It runs, is resumed approved, resumed approved again | Each execution is preceded by a `begin` save for the same key; the first carries no `attempt`, the second the round-1 `requestId`, the third the round-2 `requestId`; no ask produces a `settle` save; no unknown-outcome request is raised; the last execution's `settle` holds V | T2 |
| FR-MI4 | The durable run of FR-MI3 whose save port stops answering after the round-1 retry's `begin` (the process dies); a recovery with the journal holding that `begin` and the same answers; a run whose save port stops answering after round 1's ask returned, before the interrupt save, recovered from its `reply` checkpoint | The recoveries run; the unknown-outcome request is then answered approved | The first ends `interrupted` with an unknown-outcome request for the same key; `execute` has run twice in total, not a third time; approved, it runs once more with `ctx.answer` and `ctx.carry` undefined. The second ends `interrupted` with an unknown-outcome request, not a re-run | T2 |
| FR-MI5 | `@lugos/ag-ui` and `@lugos/elysia` served with a run interrupted by a returned ask whose `carry` holds a canary string | The client runs it; the Elysia plugin lists the requests (`GET /approvals`) and answers them | No AG-UI frame and no Elysia response body contains the canary; the interrupt is the elicitation interrupt of ADR 0007 | T6 |
| FR-MD1 | An agent whose model id is `a:m`; a run with a per-run model of the same id; a resume | They run | Each `run.started` carries `model: 'a:m'` | T2 |
| FR-MD2 | `defineAgent` with two tools named `publish`; with distinct names | The agents are defined | The first throws `LugosConfigError` naming `publish`; the second is defined | T2 |
| FR-MCP1 | The server with three tools over two pages of `tools/list`, one with `outputSchema` | `connectMcp({ url, fetch, headers, prefix: 's_' })`; then a run calling the tool with `outputSchema` against a hand-written server (the SDK server validates its own output) returning a `structuredContent` that does not match it | It resolves with three `Tool`s named `s_<name>`, each with the server's description and its `inputSchema` deep-equal to the listed one, no `validate`; the mismatching `structuredContent` reaches the model unchanged, as a value (not validated: ADR 0010, section 1); the recorded requests are the discovery and the listing pages, each with the `headers` callback's values, the callback read once per request | T4 |
| FR-MCP2 | Servers declaring each annotation combination of ADR 0010, section 3, and none; `trust` false, true and a predicate; `effects` naming one tool; `effects` naming no listed tool | `connectMcp` lists them | Effects and `idempotent` follow the table, untrusted and absent alike giving `external` and not idempotent; the predicate receives each tool's `McpToolInfo` and decides per tool; `effects` wins whatever the trust; the unknown `effects` key rejects with `LugosConfigError`; `needsApproval` comes from the caller's option with the tool's `McpToolInfo`; with `include` dropping one tool, that tool is absent and `include` saw every listed tool's `McpToolInfo` | T4 |
| FR-MCP3 | A server with a tool named `a.b`; the same with `include` dropping `a.b`; a prefix making a name longer than 64; a hand-written server listing one name twice | `connectMcp` lists them | The invalid, too-long and duplicate names reject with `LugosConfigError` naming the tool; with `a.b` dropped, the connection resolves with the other tools; a listed `publish` combined without prefix with a local `publish` makes `defineAgent` throw `LugosConfigError` | T4 |
| FR-MCP4 | An agent with the listed tools and a script calling one returning `structuredContent`, one returning only `content`, one returning `isError: true`, and one whose server handler throws | The run executes them | The model's next request holds the structured content, then the content array, then a `tool_failed` error with the server's text, then a `tool_failed` error; the run ends `end`; nothing throws | T4 |
| FR-MCP5 | A tool call in flight when the run's signal aborts | The run is aborted | The `tools/call` request's signal is aborted and the run ends `aborted` | T4 |
| FR-MCP6 | A server whose tool answers `input_required` with one form elicitation and a `requestState` S, then completes with the answer | A run calls it, the interrupt state goes through JSON, the connection is closed, a **new** connection lists the tools again, and the run resumes approved with `content` | The run ends `end` with the tool's result; the retry carries `inputResponses` `{ <key>: { action: 'accept', content } }`, `requestState` exactly S and a JSON-RPC id other than the first request's (the wording amended during T5 is withdrawn after the M6 judge, decisions 2026-12-02, 09:25); the server ran the tool twice | T5 |
| FR-MCP7 | Servers (hand-written where the SDK refuses) answering `input_required` with: two elicitations at once; no `inputRequests` and a `requestState`; a URL-mode elicitation; a `sampling/createMessage` request; a form schema with a nested object; more rounds than `maxRounds` | Runs call them, resuming approved each time they interrupt | Two elicitations give two interrupts in key order and one retry holding both answers; the bare `requestState` is retried at once without interrupt, and each such retry counts as a round; the URL mode, the sampling request, the bad schema and the extra round each end the call with `tool_failed` and no interrupt; no retry carries a `requestState` when the result had none | T5 |
| FR-MCP8 | A resumed approval whose `content` fails the form (written to the state without the desk) | The run resumes | The call ends with an `input_invalid` error and no retry is sent | T5 |
| FR-MCP9 | A fresh module scope; a hand-written server that speaks only 2025-11-25; an unreachable URL (a `fetch` that rejects) | `@lugos/mcp` is imported and `connectMcp` is called | The import adds no `globalThis` key, starts no timer and calls no `fetch`; both connections reject with `LugosError` code `mcp_unavailable`; the only `fetch` called is the caller's | T4 |
| FR-MCP10 | `@lugos/hitl`'s desk with `memoryApprovalStore` and `runs: { store: memoryRunStore(), ... }`; a durable run whose untrusted (`external`) MCP tool asks once; the interrupt recorded and answered approved; the resumed process killed after the retry's `begin`; a second process acting on `desk.resumeOptions` at `expiresAt` | The second process runs | It ends `interrupted` with an unknown-outcome request for the tool's key; the server's tool handler ran exactly twice; the run record's state holds the request's `carry` and the approval record does not | T5 |
| FR-CF1 | A vendored fixture of the 2026-07-28 client scenarios and their checks, with its source (`@modelcontextprotocol/conformance` 0.2.0-alpha.12, `requirements/2026-07-28.yaml` and each scenario's checks), marking the `auth/*` scenarios not applicable | The fixture is read | It lists `tools_call`, `request-metadata`, `sep-2322-client-request-state`, `http-standard-headers`, `http-custom-headers`, `http-invalid-tool-headers` and `json-schema-ref-no-deref` as applicable, each with a test named for it below, and every other required scenario as not applicable with its reason | T3 |
| FR-CF2 | The `tools_call` and `request-metadata` scenarios, reproduced on the server | `connectMcp` and a run calling a tool | Every check of both scenarios in the fixture holds on the recorded requests and results | T3 |
| FR-CF3 | The `sep-2322-client-request-state` scenario, reproduced on the server | Runs resumed approved, two of them in parallel | Every check of the scenario holds: the exact `requestState` echo, a new id, no `requestState` when absent, the parallel retries isolated, an answer without `resultType` never retried; that answer ends the call `tool_failed` (the 2026-07-28 schema requires `resultType` of servers on that version and keeps absent-means-complete for earlier ones; amended during T5, decisions 2026-12-02) | T5 |
| FR-CF4 | The `http-standard-headers`, `http-custom-headers` and `http-invalid-tool-headers` scenarios, reproduced on the server | `connectMcp` and runs calling the tools | Every check holds on the recorded raw requests' headers; the tools with invalid header declarations are not among the listed tools | T3 |
| FR-CF5 | The `json-schema-ref-no-deref` scenario: a tool whose `inputSchema` holds a `$ref` to a URL | `connectMcp` and a run whose model receives the tool | The model's tool definition holds the `$ref` unchanged; no request is made to its URL (the recorded requests and `denyNetwork` show none) | T3 |
| FR-OT1 | A vendored fixture of the span names, kinds and required and conditionally required attributes of `invoke_agent`, `chat` and `execute_tool` in `semantic-conventions-genai` `v0.1.0`, with file and line, marking each conditionally required attribute lugos sets or omits, with the reason (ADR 0010, section 5); `tracedAgent(agent, { tracer, clock })` with a model `prov:mod`, a conversation, a script whose step 1 calls a tool and whose step 2 ends with text | It runs | The exported spans are `invoke_agent <agent>` (INTERNAL), two `chat mod` (CLIENT) and one `execute_tool <tool>` (INTERNAL), the `chat` and tool spans children of the agent span; each holds the fixture's required attributes and the conditionally required ones it marks as set, with the run's values (`gen_ai.provider.name: 'prov'`, `gen_ai.agent.name` and `gen_ai.conversation.id` on every span, usage tokens, `gen_ai.tool.call.id`), and the agent span `lugos.run.id`; none holds an attribute the fixture marks as omitted; a model id without `:` gives both attributes the whole id; start and end times equal the clock's readings as `HrTime`; `GEN_AI_SEMCONV` is `'v0.1.0'`. With `parent` set to a context holding a span P, the agent span's parent is P; without it, the agent span is a root | T7 |
| FR-OT2 | Traced runs with: a tool returning a `tool_failed` error; a denied tool call; a run ending `max_steps`; a run ending with `run.error` `model_incomplete`; an interrupted run resumed approved; a durable run recovered from a `model` checkpoint | They run | The failed tool span has `error.type: 'tool_failed'` and status ERROR; the denied one has `lugos.tool.result: 'denied'` and status UNSET; the `max_steps` agent span has `lugos.stop_reason` and status UNSET; the errored run's open spans end with `error.type: 'model_incomplete'` and status ERROR; the resume makes a second `invoke_agent` span with the same `lugos.run.id` and the resumed call an `execute_tool` span with its `gen_ai.tool.call.id` and `lugos.resumed: true`; a recovered run's `usage` before any step adds to the totals with no `chat` span; no span is left open | T7 |
| FR-OT3 | A provider registered globally with a span processor counting `onStart` and an exporter counting exports, unregistered (`trace.disable()`) in a `finally`; a fresh module scope | An agent runs without `tracedAgent`; `@lugos/otel` is imported and `tracedAgent` built but not run | The processor counts 0 started spans and the exporter 0 exports; the import and the call add no `globalThis` key, start no timer and call no `fetch` | T7 |
| FR-OT4 | A canary string in the run's input, a tool's arguments, its result, another tool's error message and the output; a traced run with default options; the same with `content: 'span'` | They run | With the default, no attribute or span event of any span holds a content key (`gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`) or a value (status descriptions included) containing the canary; with `'span'`, `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` hold the structured content, `gen_ai.system_instructions` stays absent, and no status description holds the error message's canary | T7 |
| FR-OT5 | The same run traced and untraced; a traced run broken out of after its first `text.delta`; a traced run consumed only by awaiting `result`; the AG-UI handler serving a traced agent | They run | The traced events equal the untraced ones (ids normalised) and the results are equal; the broken run ends `aborted`, and its agent span ends with `lugos.stop_reason: 'aborted'` and the step's `chat` span ended; the result-only run exports the same spans as the iterated one; the served run's spans are exported and the client completes the stream | T7 |
| FR-OT6 | The fold `spans` (domain), applied to event sequences listed in the test: each terminal outcome (`end`, `max_steps`, `budget`, `denied`, `aborted`, `interrupted`, `run.error`), a parallel tool batch, a resume, a recovery whose `usage` comes before any step, and a replayed `run.started` without `model` | It folds them | Every started span is ended exactly once; `ops` hold no content unless `content: 'span'`; the fold is pure (same input, same output) | T7 |

### Roadmap exit criteria, traced

The roadmap row for M6 is amended in one place (ADR 0010, section 8): "passes the applicable official conformance scenarios against an in-process server built with the official server SDK" becomes "passes acceptance tests ported from the applicable client scenarios of the official conformance suite (0.2.0-alpha.12, 2026-07-28), against an in-process server built with the official server SDK".

| Roadmap exit criterion | Shown by | Flag |
|---|---|---|
| The MCP client passes the applicable conformance scenarios (amended) | FR-CF1 to FR-CF5; FR-MCP1, FR-MCP4, FR-MCP9 | Ported checks, not the official harness |
| Tool annotations map to effects | FR-MCP2, FR-MCP3, FR-MD2 | — |
| A server elicitation goes through an interrupt and a resume | FR-MCP6 to FR-MCP8, FR-MCP10 (served by the official server SDK); FR-MI1 to FR-MI5 | — |
| OTel spans follow the pinned conventions | FR-OT1, FR-OT2, FR-OT6 | Conventions in *Development* status |
| With OTel disabled, 0 spans and 0 exports | FR-OT3 | — |
| Message content is off by default | FR-OT4 | — |

### Deliverables

- **D-1.** ADR 0010 approved after its independent review and the maintainer's yes on D1 to D4; [decisions.md](decisions.md) logs the approval, its main choices, the roadmap amendment, the size targets (`mcp` 400, `otel` 350) and the core cap (70 lines, tripwire 55); `dependency-graph.json` and [design.md](design.md) gain the `@lugos/mcp` entry and the `@lugos/otel` layers.
- **D-2.** READMEs of `@lugos/mcp` and `@lugos/otel` (purpose, install, a `ts runnable` example against an in-process server or a test tracer, API, non-goals and the limits of ADR 0010, Consequences); the core, `hitl` and root READMEs for the new core API, the duplicate-name rule, `parseElicitation` and the sensitivity of stored run state; API snapshots and changesets; glossary terms (*returned ask*, *carry*, *trusted server*, *traced agent*, `mcp_unavailable`), written in T1 with the approval.

### Non-functional requirements

- **NFR-1.** Coverage of at least 90 % of lines and 85 % of branches for the core, `mcp` and `otel` (Vitest on Node 22).
- **NFR-2.** 0 network attempts; every stage except `install` and `live` runs with `--network=none`.
- **NFR-3.** Core growth capped at 70 lines, tripwire at 55 after T2 (ADR 0010, section 7); `mcp` ≤ 400, `otel` ≤ 350, `hitl` ≤ 900.
- **NFR-4.** New dependencies only D1 to D4, at the versions of ADR 0010, section 9; the licence scan and the deny-list stay green; `@lugos/mcp`'s source imports only the SDK's main entry and no `node:*`.
- **NFR-5.** No SDK or zod type in `api/mcp.d.ts`; no `@opentelemetry/*` type in `api/otel.d.ts` but `Tracer` and `Context`.
- **NFR-6.** Both new packages pass on Bun and on Node 22, 24 and 26.

### Pending maintainer decisions

None: D1 to D4 were answered yes on 2026-12-02.

### Tasks

Each task ships its package's README, API snapshot and changeset in the same commit; the coordinator owns `api/`, `.changeset/`, root files and `docs/`, and writes them when integrating. Each behavioural task starts with the failing acceptance test of every criterion it owns.

| # | Deliverable | Owner (exclusive paths) | Blocked by |
|---|---|---|---|
| T1 | ADR 0010 and this specification: independent review, the maintainer's yes on D1 to D4, approval; D1 to D4 installed; both packages scaffolded and registered (graph, `size.ts`, `typecheck`, `tsconfig.build.json`, coverage, licence copies); glossary; decisions.md (D-1); Beads tasks | Coordinator | — |
| T2 | Core: `toolElicitation`, `isToolElicitation`, `ApprovalRequest.carry`, `ToolContext.carry`, the extended attempt rule, `run.started.model`, duplicate tool names refused (FR-MI1 to FR-MI4, FR-MD1, FR-MD2); the earlier core tests whose exact `run.started` gains `model` updated, as ADR 0010, section 7 records; report the core growth (tripwire) | Core owner (`packages/core/**`) | T1 |
| T3 | `mcp`: the conformance fixture (FR-CF1, green) and the ported scenarios that need no elicitation (FR-CF2, FR-CF4, FR-CF5), written first; once their red is observed and recorded, committed as `.test.ts.pending` so the gate stays green without skipping a test (the precedent of decisions 08:40, 30 Nov) | Worker A (`packages/mcp/test/conformance/**`) | T1 |
| T4 | `mcp`: `connectMcp`, selection, listing, names, effects, `execute` and errors (FR-MCP1 to FR-MCP5, FR-MCP9); T3's `.pending` files renamed and FR-CF2, FR-CF4, FR-CF5 green | Worker A (`packages/mcp/**`) | T2, T3 |
| T5 | `mcp`: input-required rounds, retries and the durable end-to-end case (FR-MCP6 to FR-MCP8, FR-MCP10, FR-CF3); `parseElicitation` in `hitl`, with its README, snapshot and changeset | Worker A; `packages/hitl/src/index.ts`, `packages/hitl/src/domain/elicitation.ts` and the hitl README, snapshot and changeset by the coordinator, before Worker A starts | T2, T4 |
| T6 | `ag-ui` and `elysia`: FR-MI5 (tests first; source changes only if a frame or a response leaks `carry`) | Worker B (`packages/ag-ui/**`, `packages/elysia/**`) | T2 |
| T7 | `otel`: the fold, `tracedAgent`, the conventions fixture and constants (FR-OT1 to FR-OT6) | Worker C (`packages/otel/**`) | T1, T2 (FR-MD1) |
| T8 | READMEs and root README (D-2), changesets, glossary sync; **Status:** `in exit`; independent judge; milestone report with the roadmap amendment | Coordinator | T2 to T7 |

Rules:

- **Core tripwire.** After T2 the core owner reports the measured core growth; above 55 lines work stops and reports (ADR 0010, section 7).
- **Parallelism.** After T1: T2, T3 and the scaffold-only part of T7 in parallel; after T2: T5 (once T4 is done), T6 and T7. Paths are disjoint.
- **Frozen seams.** The core API of T2 is frozen when T2 closes; a later change is announced to Workers A to C.
- **No cassette changes** and no live call.
- **Commits.** One commit per task, with a DCO sign-off.
- **Review.** A limited self-review per task; the epic review is T8's independent judge (rubric `slice-acceptance` v1.1.0, weighted mode); M6 exits after it and the maintainer's acceptance.
- **Stop budget.** At most three correction attempts per task, then report.

## M7 — specification

**Status:** done (accepted by the maintainer on 2026-12-02 at 13:51, after the independent judge: accept with findings, 88/100, findings fixed with tests). Approved (agent, under the delegation of 2026-11-29 (19:33), on 2026-12-02 at 10:17), after an independent review ("revise": B1 to B3, I1 to I3, M1 to M13, all applied) and its delta review ("approve with changes": C1 to C4 applied) of this specification and [ADR 0011](../decisions/0011-open-responses-and-a2a.md). The approval covers at once the Open Responses half: FR-OR1 to FR-OR11, T1's parts that do not concern `@lugos/a2a`, T2 and T6 (T6 also needs a yes to Q1). The A2A half (FR-A2A1 to FR-A2A11, FR-ACF1 to FR-ACF3, T1's `@lugos/a2a` parts, T3 to T5) takes effect only after the maintainer's yes on D1 (ADR 0011, section 13); if he refuses it, that half is rewritten under a new ADR.

The design decisions are in [ADR 0011](../decisions/0011-open-responses-and-a2a.md). The research behind them is the M7 research of 2026-12-02 and the offline smoke run of `@a2a-js/sdk` 1.3.0 the same day, with their primary sources listed in the ADR.

### Goals

- **G1.** `@lugos/provider-openai-compatible` gives a `ModelPort` that speaks Open Responses 2026-04-24 (`provider.responses(modelId)`), statelessly: the whole history every step, `store: false`, no stored item referenced, sharing the provider's credentials, retries, errors and SSE reader.
- **G2.** That model passes the provider contract suite on hand-written cassettes in the Open Responses wire format, each request and event checked against a pinned excerpt of the standard's OpenAPI file, and its own criteria cover what the contract does not check.
- **G3.** An agent uses a remote A2A 1.0 agent as one tool through `@lugos/a2a`, built on the official SDK, with nothing reaching the network but the caller's URL, and the origin it allows, through the caller's `fetch`.
- **G4.** A remote task in `INPUT_REQUIRED` becomes a lugos interrupt; the resume, in the same process or after a restart, continues the same remote task, and a durable run keeps the attempt rule of ADR 0008, with a retry sending the same round-0 `messageId`.
- **G5.** The draft ACTS client parse tests and the TCK client requirements pass, ported offline, and the client completes a task against an in-process server built with the SDK's server classes.

### Non-goals

- Open Responses reasoning items, refusals (as text or as a finish reason), annotations, log probabilities, `phase`, `seed`, cached and reasoning token counts, multimodal input, hosted tools, `parallel_tool_calls`, server-side state, `/responses/compact` and the WebSocket mode (ADR 0011, section 4).
- Clamping or refusing a `maxOutputTokens` below the standard's minimum of 16 (ADR 0011, section 2).
- A fallback that sends tool results as `user` messages for a server that refuses `function_call_output` (ADR 0011, section 5).
- A2A over HTTP+JSON or gRPC; streaming, polling, `GetTask`, `SubscribeToTask`, push notifications; `CancelTask` on abort or on a denied ask; signed and extended cards; data or file parts from the model; a model-chosen `contextId`; `AUTH_REQUIRED` as a question; re-attaching a remote task after a crash; the 0.3 compatibility layer (ADR 0011, sections 6 to 10, Consequences).
- Carrying `answer` and `carry` into an approved unknown-outcome retry (ADR 0010, section 4; ADR 0011, section 10).
- Any core, `@lugos/hitl` or `@lugos/testing` change (ADR 0011, section 12).
- Any network access in tests; the live session of Q1 is not an exit criterion.

### Criteria

The seam is each package's public API. Every test is offline under `denyNetwork`, with scripted models and fixed clocks and ids. *The Open Responses cassettes* are hand-written `recordReplay` cassettes in the Open Responses 2026-04-24 wire format under `packages/provider-openai-compatible/test/cassettes/responses-*/`, for `baseURL` `https://api.example.invalid/v1` and `apiKey: () => 'test-key'`, with short ids (`resp_1`, `msg_1`, `fc_1`, `call_1`), never a UUID, a run of 32 or more hexadecimal digits or a run of 40 or more letters and digits (the secret scan, FR-K5); each event's `data` holds its full payload, terminal responses included. *The schema excerpt* is the vendored excerpt of the 2026-04-24 OpenAPI file (ADR 0011, section 5) under `packages/provider-openai-compatible/test/fixtures/open-responses-2026-04-24/`. *The A2A server* is in-process: `DefaultRequestHandler`, `InMemoryTaskStore` and `JsonRpcTransportHandler` from `@a2a-js/sdk/server` 1.3.0, behind the test-only `Request => Response` adapter of `packages/a2a/test/support/`, serving its card at `http://agent.test/.well-known/agent-card.json` and JSON-RPC at the card's interface URL; it is reached through a `fetch` passed to `connectA2a` that calls the adapter, records each raw `Request`, honours its `signal`, and refuses any JSON-RPC method other than `SendMessage` (so every A2A test enforces ACTS CLIENT-CAP-001); it never touches the global `fetch`. Its executor chooses its behaviour from the message text, as the TCK's server does (`tck-complete-task`, `tck-message-response`, `tck-input-required`, `tck-multi-turn`, `tck-reject-task`, `tck-fail-task`, `tck-cancel-task`, `tck-auth-required`, `tck-wait`). Server-generated ids are compared with what the server recorded, never asserted by value. A behaviour the SDK refuses to produce comes from a `Request => Response` handler written in the test, named as a hand-written wire fixture (ADR 0010, section 6). *A durable run* uses `@lugos/hitl`'s desk with `memoryApprovalStore` and `memoryRunStore`, or a save port double written in the package's own tests, as in M6.

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-OR1 | `openAICompatible({ name: 'p', baseURL, apiKey, fetch: recordReplay(...) }).responses('m')` over Open Responses cassettes written for `modelPortContract`'s two scenarios | Each contract case runs | Every case passes; the model's id is `p:m` | T2 |
| FR-OR2 | The schema excerpt, vendored as the transitive `$ref` closure of `CreateResponseBody` and the 24 streaming event schemas, with its source URL, the commit `dce9ddb`, the excerpt rule and the Apache-2.0 licence text; every Open Responses cassette; two planted events written in the test, one missing a required field of its schema and one with a field of the wrong JSON type | The fixture check reads them | Every request body holds, at its top level, only fields declared by `CreateResponseBody`, and every field it holds matches its schema (nested schemas may be open, such as a tool's `parameters`, `EmptyModelParam`); every SSE event's `type` is one of the 24 standard event types or slug-prefixed (`<slug>:<name>`), its `data.type` equals it, and each standard event, its `response`, its `item`, its `part` and its `error` hold the required fields of their schemas with their types (reading `type`, `required`, `properties`, `items`, `enum`, `const`, `$ref`, `allOf`, `oneOf` and `anyOf` only, so the `allOf: [{ $ref }, { description }]` wrappers are followed; the other keywords listed in the test as not checked); the two planted events fail, each naming the event and the field's path | T2 |
| FR-OR3 | A `ModelRequest` with a system message, a user message, an assistant message with text and two tool calls, a tool message with a value result (a JSON object), an error result and a denied result, then a user message | The model sends it | The request is a `POST` to `{baseURL}/responses` whose body holds `model: 'm'`, `stream: true`, `store: false`, and no `previous_response_id`, `conversation`, `include`, `background`, `instructions`, `stream_options`, `parallel_tool_calls` or item `id`; `input` holds, in order, a `message` item with role `system` and the system text, a `user` message with an `input_text` part, an `assistant` message with an `output_text` part, two `function_call` items with each tool call's `call_id`, `name` and `arguments` equal to its `input`, three `function_call_output` items with the matching `call_id`s and `output` the result's output (a string as is, the object as its JSON text), and the last `user` message; an assistant message holding only tool calls gives no `message` item | T2 |
| FR-OR4 | Requests with: two tools and each `toolChoice` (`'auto'`, `'none'`, `'required'`, `{ type: 'tool', name: 'get_weather' }`); no tool; `responseFormat: { type: 'json', schema }`; `maxOutputTokens: 8` and `temperature: 0`; `seed: 7`; a provider built with `maxTokensField: 'max_completion_tokens'` | The model sends each | Each tool is `{ type: 'function', name, description, parameters, strict: false }` with `parameters` deep-equal to its `inputSchema`; `tool_choice` is `'auto'`, `'none'`, `'required'` and `{ type: 'function', name: 'get_weather' }`; with no tool, neither `tools` nor `tool_choice` is present; the JSON format gives `text: { format: { type: 'json_schema', name: 'output', schema } }`; the body holds `max_output_tokens: 8` (unclamped) and `temperature: 0`, and no `max_tokens` or `max_completion_tokens` whatever `maxTokensField`; no body holds `seed` | T2 |
| FR-OR5 | Cassettes streaming three `response.output_text.delta` events then `response.completed` with `usage` (cached and reasoning token counts included), with and without a final `[DONE]`; a `response.completed` with `usage: null` (the schema requires the field) | They are streamed | The parts are three `text-delta`s in order, then one `finish { unified: 'stop', raw: 'completed' }` with `usage` exactly `{ inputTokens, outputTokens, cachedInputTokens, reasoningTokens }` from the terminal response (amended during M12 T3, decisions 3 Dec, "M12 T3 provider-http usage"); the same parts without `[DONE]`; without `usage`, the `finish` has no `usage` | T2 |
| FR-OR6 | A cassette with two `function_call` items (`output_index` 1 and 2, after a text message), each announced by `response.output_item.added`, its arguments split across several `response.function_call_arguments.delta` events and closed by `response.output_item.done`, then `response.completed`; a cassette whose second function call item has no `output_item.done` before `response.incomplete` with reason `max_output_tokens`; a cassette with one streamed `function_call` item whose `response.completed` output holds a second `function_call` never streamed as an item | They are streamed | The first gives its text deltas, then exactly two `tool-call` parts in `output_index` order, with `callId` the item's `call_id`, `name` its `name` and `input` its `arguments` byte for byte, then `finish { unified: 'tool-calls', raw: 'completed' }`; the second gives the unfinished function call item assembled from its `output_item.added` and its deltas, then `finish { unified: 'length', raw: 'max_output_tokens' }`; the third gives the streamed function call item, then the second function call item from the terminal output, then `finish { unified: 'tool-calls', raw: 'completed' }` (the finish reason follows the `tool-call` parts emitted, not the terminal output) | T2 |
| FR-OR7 | Cassettes ending with `response.incomplete` whose reason is `content_filter`, and `other_reason`; a body that ends after deltas with no terminal event; a body with `[DONE]` and no terminal event | They are streamed | `finish` is `content-filter` and `other`, each with `raw` the reason; both bodies without a terminal event give `finish { unified: 'interrupted' }` | T2 |
| FR-OR8 | Cassettes with: an `error` event then `response.failed`; an `error` event whose `code` is `null`; `response.failed` alone; a `data` field that is not JSON; a 429 with `Retry-After` then a 200, with an injected `sleep` and an `apiKey` returning `k1` then `k2`; a 400 error envelope | They are streamed | The first gives exactly one `error` part, a `ProviderError` with `status: 200`, `providerCode` and message from the `error` event, `retryable: false`, and no part after it; with a `null` code, `providerCode` is the error's `type`; the second gives one `error` part from `response.error`; the third one `error` part; the 429 is retried once after the injected sleep, the two attempts carry `Bearer k1` and `Bearer k2`, and the stream then completes; the 400 is not retried and gives one `error` part with `requestSent: true` and the envelope's message | T2 |
| FR-OR9 | A cassette holding the events of FR-OR6's first cassette interleaved with `response.created`, `response.in_progress`, `response.content_part.added` and `.done`, `response.output_text.done`, `response.output_text.annotation.added`, `response.function_call_arguments.done`, reasoning summary and reasoning events with a `reasoning` output item, `response.refusal.delta` and `.done` with a refusal part, and a slug-prefixed `acme:trace` event | It is streamed | The parts equal those of FR-OR6's first cassette; no part holds the refusal's or the reasoning's text | T2 |
| FR-OR10 | An agent with the `responses` model over cassettes, one tool `get_weather`, a system instruction and a script of two model calls (a tool call, then text) | It runs | It ends `end` with the second model call's text; the second request's `input` holds the system item, the user message, the `function_call` item of the first reply and a `function_call_output` item with the same `call_id` and the tool's value, in that order, with `store: false`; `denyNetwork` records 0 attempts | T2 |
| FR-OR11 | A `responses` model whose iteration is broken by an abort after the first `text-delta`; `responses('')`; the provider built and `responses('m', { apiKey })` called, with a `fetch` that counts its requests; a per-model `apiKey` and a provider `headers` | They are used | The abort makes iteration reject with exactly `signal.reason` and no part follows; `responses('')` throws `LugosConfigError`; construction and `responses()` call no `fetch`; the request carries the per-model key and the provider's header, merged as for `chat` | T2 |
| FR-A2A1 | The server, whose card has `name: 'Weather Agent'`, a description, two skills and one `JSONRPC` interface at protocol version `1.0` on its own origin; another server whose card is named `weather_agent`, served under a path | `connectA2a({ url: 'http://agent.test', fetch, headers, name: 'weather' })`; the same without `name`; with `name: 'a.b'`; `connectA2a({ url: 'http://agent.test/agents/weather', ... })` on the second server without `name` | The first resolves with `{ tool, card }`: `tool.name` `'weather'`, `tool.description` the card's description followed by each skill's name and description, `inputSchema` deep-equal to ADR 0011, section 7's, effect `external`, no `idempotent`, no `validate`; `card` holds the card's name, description, version, the selected endpoint and the skills; the recorded requests are one `GET` of `/.well-known/agent-card.json` carrying the `headers` callback's values and `A2A-Version: 1.0`, the callback read once; without `name` and with `'a.b'` it rejects with `LugosConfigError` naming the name; the second reads its card at `http://agent.test/agents/weather/.well-known/agent-card.json` and resolves with a tool named `weather_agent` | T4 |
| FR-A2A2 | Cards whose only `JSONRPC` interface is on another origin (`https://elsewhere.test`), on `http` instead of `https` for an `https` URL, and on another port; the first with `origins: ['https://elsewhere.test']`; cards with only an `HTTP+JSON` interface, with a `JSONRPC` interface at protocol version `0.3`, answered with 404 or with a redirect (307) to another origin; cards not valid for lugos (ADR 0011, section 7): a JSON array, a card without `name`, a card without `supportedInterfaces`, a selected interface whose `url` is not absolute; a `fetch` that rejects; invalid options (`url` not absolute, no `fetch`, an `origins` entry that is not an origin, `maxRounds: 0`); `headers` returning `A2A-Version` and `content-type`; a connected tool whose `headers` callback returns `a2a-version` on its second read | `connectA2a` is called, and with `origins` and the last connection a run calls the tool | The three cross-origin cards reject with `LugosConfigError` naming the endpoint's origin, and no request reaches it; with `origins`, the connection resolves and the tool call's `SendMessage` goes to the listed origin; the unusable and invalid cards, the redirect and the rejecting `fetch` reject with `LugosError` code `a2a_unavailable`; every recorded request, the card's and every `SendMessage` included, has `redirect: 'error'`, and no request follows the redirect; the invalid options reject with `LugosConfigError` before any request; each reserved header makes `connectA2a` reject with `LugosConfigError` naming it, and the later read ends the tool call `tool_failed` with no `SendMessage` | T4 |
| FR-A2A3 | The connected tool and a script calling it with `{ message: 'tck-complete-task weather' }`, on a server whose executor completes the task with a text artifact and a data artifact | The run executes it | The run ends `end`; the model's next request holds the value `{ text, data, taskId, contextId }` with the artifact's text, the data part's value and the task's ids as the server recorded them; the one `SendMessage` request is a `POST` to the interface URL with method `SendMessage`, `A2A-Version: 1.0`, the `headers` values, and a message with role `ROLE_USER`, one part `{ text: 'tck-complete-task weather' }`, `messageId` `<idempotencyKey>:0`, no `taskId` or `contextId`, and `configuration.returnImmediately` absent or false | T4 |
| FR-A2A4 | Scripts calling the tool with: `tck-message-response` (a direct message with a text and a data part); `tck-reject-task`, `tck-fail-task`, an executor that throws, `tck-cancel-task` and `tck-auth-required`, each with a status message; a hand-written server answering a blocking `SendMessage` with a task in `TASK_STATE_WORKING`; a server answering a JSON-RPC error; a 500 with a text body; inputs `{ message: 3 }` and `{}` | The runs execute them | The direct message is a value `{ text, data }` with no `taskId`; each failing state, the thrown executor (a `FAILED` task) and `AUTH_REQUIRED` give a `tool_failed` error naming the state and holding the status text; `WORKING` gives a `tool_failed` error holding the `taskId`, and no other request follows; the JSON-RPC error gives a `tool_failed` error naming the error; the 500 gives a `tool_failed` error; the invalid inputs give `input_invalid` errors and send no request; every run continues to its next step; nothing throws | T4 |
| FR-A2A5 | A tool call in flight on `tck-wait` (the executor waits; the test `fetch` honours the `Request`'s `signal`) when the run's signal aborts; the same during a resumed round, the `taskId` known; `connection.tool.execute` called directly with valid input and a `ctx.signal` already aborted | The runs are aborted; `execute` runs | The `SendMessage` request's signal is aborted and the run ends `aborted`; no `CancelTask` or other request follows in either case; the direct `execute` rejects with exactly the signal's reason and sends no `SendMessage` | T4 |
| FR-A2A6 | The server's executor answering `tck-input-required` with `TASK_STATE_INPUT_REQUIRED` and the status message `Which city?`; another answering it with a status message holding only a data part | A run calls the tool | The run ends `interrupted` with one request holding `elicitation` `{ message: 'Which city?', requestedSchema }` with ADR 0011, section 9's form, and `carry` `{ taskId, contextId, round: 1 }` with the server's ids; the form passes `@lugos/hitl`'s `parseElicitation`; no tool result reached the model; the second gives the message `The remote agent weather needs more input.` | T5 |
| FR-A2A7 | The interrupt of FR-A2A6 | Its state goes through JSON, a **new** `connectA2a` and a new agent are built, and the run is resumed approved with `content: { reply: 'Paris' }` | One new `SendMessage` is sent, with the task's `taskId` and `contextId`, role `ROLE_USER`, one part `{ text: 'Paris' }` and `messageId` `<idempotencyKey>:1`; the executor saw it on the same task; the task completes, the model's next request holds the value, and the run ends `end` | T5 |
| FR-A2A8 | `tck-multi-turn` (ACTS CORE-MULTI-001: two asks, then completion); the same with `maxRounds: 1`; the interrupt of FR-A2A6 resumed denied with a reason; the same resumed approved with contents `{ reply: 3 }`, `{}`, `{ reply: 'x', other: 1 }` and `'Paris'`, written to the state without the desk; the same resumed approved with `{ reply: 'Paris' }` after its request's `carry` was replaced in the state by `{ taskId: 1, contextId: 'c', round: 1 }`, `{ taskId: 't', round: 1 }` and `{ taskId: 't', contextId: 'c', round: 0.5 }` | The runs resume each time they interrupt | Multi-turn completes after two resumes, with `messageId`s `<key>:0`, `<key>:1` and `<key>:2` on the same task and `round` 1 then 2 in the carries; with `maxRounds: 1` the second ask ends the tool call `tool_failed` with no interrupt; the denial reaches the model as `denied` and no request is sent; each invalid content ends the tool call `input_invalid` and each malformed carry ends it `tool_failed`, and no request is sent | T5 |
| FR-A2A9 | `@lugos/hitl`'s desk with `memoryApprovalStore` and `runs: { store: memoryRunStore(), ... }`; a durable run whose (`external`) A2A tool asks once; the interrupt recorded and answered approved through the desk; a second process with a new connection acting on `desk.resumeOptions` | The second process runs | It ends `end` with the task's value; the server saw exactly one first message and one follow-up, on the same task; the run record's state holds the request's `carry` and the approval record does not | T5 |
| FR-A2A10 | A durable run whose save port stops answering at the tool's settle after its first `SendMessage` reached the server (the process dies); the same after the round-1 follow-up of FR-A2A7 reached it | Each is recovered and its unknown-outcome request is answered approved | Each recovery ends `interrupted` with an unknown-outcome request for the tool's key; approved, `execute` runs once more and sends one `SendMessage` whose `messageId` equals the first message's, `<key>:0`, with no `taskId` or `contextId` | T5 |
| FR-A2A11 | A fresh module scope; the suite-wide `denyNetwork`; a connection with `effect: 'read'`, and one with `needsApproval: true` | `@lugos/a2a` is imported; `connectA2a` is called and runs call each tool | The import adds no `globalThis` key, starts no timer and calls no `fetch`; `denyNetwork` records 0 attempts across connection and runs (the only `fetch` called is the caller's); `effect: 'read'` gives a `read` tool and `needsApproval: true` makes the first tool call interrupt for approval before any `SendMessage` | T4 |
| FR-ACF1 | A vendored fixture of the A2A client tests and requirements, with their sources: ACTS (draft, `a2aproject/a2a-itk` at `604239c697`, `scenarios/acts/client-parsing.acts.yaml`, mirrored from the open pull requests #1882 and #2227 of `a2aproject/A2A`) and the TCK (`a2aproject/a2a-tck` at `5e6f37c2d3`, `tck/requirements/versioning.py` and `agent_card.py`) | The fixture is read | It lists CLIENT-PARSE-001 to -006, CLIENT-CAP-001, CORE-MULTI-001 (`multi-turn.acts.yaml`, draft), VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001 as applicable, each marked draft or released and with a test named for it below (CORE-MULTI-001: FR-A2A8), and CLIENT-AUTH-001 as not applicable, with its reason (no extended card); each adaptation is named on its entry: every golden payload's JSON-RPC id replaced by the id the SDK sent; CLIENT-PARSE-003, -004 and -006, whose operation is `get_task`, served as `SendMessage` replies; the bare `Task` results of 003 and 006 wrapped as `{ task }`; for VER-CLIENT-002, the card served as `1.0.1` while the SDK handler is built on `1.0` (the SDK server matches versions exactly, ADR 0011, section 11) | T3 |
| FR-ACF2 | The golden payloads of CLIENT-PARSE-001 to -006, each served byte for byte except the adaptations FR-ACF1's fixture lists for it, by a hand-written wire fixture after a fixed card | A run calls the tool once per payload | 001 (a completed task) and 003 give values holding the artifacts' text and the task's ids; 002 (a direct message) a value without `taskId`; 004 (a JSON-RPC error envelope) a `tool_failed` error naming the error; 005 (`INPUT_REQUIRED` with a status message) an interrupt whose message is the status text; 006 (text, data, raw and url parts) a value whose `text`, `data` and `files` hold the parts in order, the url part by reference and the raw part as `{ filename?, mediaType?, bytes }` with its byte count and no content | T3 |
| FR-ACF3 | VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001 and CLIENT-CAP-001 on the server: a served card whose interface declares `protocolVersion: '1.0.1'` and `tenant: 't1'`, the SDK handler built on the same card declaring `1.0` (the adaptation of FR-ACF1); a card with no tenant; runs that complete a task, ask and are resumed until completion, are aborted in flight, and end on a failed task | `connectA2a` and the runs | Every recorded request, the card request and the resumed round included, carries `A2A-Version` exactly `1.0`; the `1.0.1` interface is selected; with `t1`, every JSON-RPC request's `params.tenant` is `t1`, and without, none holds `tenant`; every JSON-RPC method these runs sent is `SendMessage` (CLIENT-CAP-001; the tests' `fetch` refuses any other in every A2A test) | T3 |

### Roadmap exit criteria, traced

The roadmap row for M7 is amended in one place (ADR 0011, section 11): "The Open Responses adapter passes the provider contract suite on cassettes. The A2A client completes a task against an in-process server built with the official SDK" becomes "The Open Responses adapter passes the provider contract suite on hand-written cassettes in the Open Responses 2026-04-24 wire format, each checked against a pinned excerpt of its OpenAPI schema. The A2A client completes a task against an in-process server built with the official SDK's server classes behind a test-only `Request => Response` adapter".

| Roadmap exit criterion | Shown by | Flag |
|---|---|---|
| The Open Responses adapter passes the provider contract suite on cassettes (amended) | FR-OR1, FR-OR2; FR-OR3 to FR-OR11 for what the contract does not check | Hand-written cassettes: consistency with the pinned standard, not interoperability (Q1) |
| The A2A client completes a task against an in-process server built with the official SDK (amended) | FR-A2A3, FR-A2A7, FR-A2A9; FR-ACF1 to FR-ACF3; FR-A2A1, FR-A2A2, FR-A2A4, FR-A2A5, FR-A2A11 | The server's HTTP glue is lugos's test adapter; ACTS is a draft |
| `INPUT_REQUIRED` becomes an interrupt | FR-A2A6 to FR-A2A10; FR-ACF2 (CLIENT-PARSE-005) | — |

### Deliverables

- **D-1.** ADR 0011 approved after its independent review, and the maintainer's yes on D1; [decisions.md](decisions.md) logs the approval, its main choices, the roadmap amendment, the size targets (`provider-openai-compatible` 1,150, `a2a` 350) and the core at 0 lines; `dependency-graph.json` and [design.md](design.md) gain the `@lugos/a2a` entry.
- **D-2.** READMEs: the provider's (the `responses` model, the two wire formats, and the limits of ADR 0011, sections 2 to 5 and Consequences, including that a run near its budget may end with `run.error` instead of `budget` on a server that refuses `max_output_tokens` below 16) and `@lugos/a2a`'s (purpose, install, a `ts runnable` example whose `fetch` is a short hand-written function answering the card and one `SendMessage` reply, not the unexported test adapter; API; non-goals; the limits of ADR 0011, Consequences, Node and Bun only included); the root README; API snapshots and changesets; glossary terms (*remote agent*, *remote task*, *agent card*, *endpoint origin*, `a2a_unavailable`, *Open Responses model*), written in T1 with the approval.

### Non-functional requirements

- **NFR-1.** Coverage of at least 90 % of lines and 85 % of branches for `a2a` (Vitest on Node 22); the provider stays measured as before.
- **NFR-2.** 0 network attempts; every stage except `install` and `live` runs with `--network=none`.
- **NFR-3.** Core growth 0 lines (204 of ADR 0009's 250 remain for M8); `testing` and `hitl` unchanged; `provider-openai-compatible` ≤ 1,150, `a2a` ≤ 350.
- **NFR-4.** The only new dependency is D1, at the version of ADR 0011, section 13; the provider gains none; the licence scan and the deny-list stay green; `@lugos/a2a`'s source imports only `@a2a-js/sdk/client`, `@a2a-js/sdk` and `@a2a-js/sdk/errors`, and no `node:*`, checked by a unit test that reads the import specifiers of `packages/a2a/src/**`.
- **NFR-5.** No SDK type in `api/a2a.d.ts`; `api/provider-openai-compatible.d.ts` changes only by `responses`.
- **NFR-6.** Both packages pass on Bun and on Node 22, 24 and 26.

### Pending maintainer decisions

- **D1** (ADR 0011, section 13): `@a2a-js/sdk` 1.3.0, exact, with `jose` ^6 (MIT). Nothing in T3 to T5 starts before his yes, and the A2A criteria take effect only then; T2 does not need it. If he refuses, the A2A half is rewritten under a new ADR.
- **Q1** (ADR 0011, section 5): one live session against Scaleway's `/v1/responses`, with your key at the hidden prompt and a cost of a few cents, to see whether it accepts `function_call` and `function_call_output` items (a tool loop), a `system` input item, `max_output_tokens` below 16 and a named `tool_choice`? Not an exit criterion. Default without it: hand-written cassettes only, and the README says Scaleway's tool loops over `/v1/responses` are unverified.

### Tasks

Each task ships its package's README, API snapshot and changeset in the same commit; the coordinator owns `api/`, `.changeset/`, root files, `scripts/` and `docs/`, and writes them when integrating. Each behavioural task starts with the failing acceptance test of every criterion it owns.

| # | Deliverable | Owner (exclusive paths) | Blocked by |
|---|---|---|---|
| T1 | ADR 0011 and this specification: independent review, approval; D1 and Q1 put to the maintainer; the provider's size target; after his yes on D1 only, D1 installed and `@lugos/a2a` scaffolded and registered (graph, `size.ts` and its test with both targets, `typecheck`, `tsconfig.build.json`, coverage, `examples/no-side-effects.test.ts`, licence copies); glossary; decisions.md (D-1); Beads tasks | Coordinator | — |
| T2 | Provider: the schema excerpt and its check (FR-OR2), the Open Responses cassettes, then the `responses` model, its mapping, stream fold and transport, the SSE reader moved to `transport/sse.ts` (FR-OR1, FR-OR3 to FR-OR11) | Worker A (`packages/provider-openai-compatible/**` except `test/live/**` and `test/cassettes/live*/**`) | T1 (the size target) |
| T3 | `a2a`: the test adapter and executor (`test/support/**`), the conformance fixture (FR-ACF1, green) and the ported tests (FR-ACF2, FR-ACF3), written first; once their red is observed and recorded, committed as `.test.ts.pending` so the gate stays green without skipping a test (the precedent of decisions 08:40, 30 Nov) | Worker B (`packages/a2a/test/support/**`, `packages/a2a/test/conformance/**`) | T1, and the maintainer's yes on D1 |
| T4 | `a2a`: `connectA2a`, the card, the endpoint and its origin, names, the tool, `execute`, values, failures and abort (FR-A2A1 to FR-A2A5, FR-A2A11); the unit test of NFR-4 on the source's imports; T3's `.pending` files renamed and FR-ACF2, FR-ACF3 green | Worker B (`packages/a2a/**`) | T3 (so D1) |
| T5 | `a2a`: `INPUT_REQUIRED` rounds, the answer check, the durable end-to-end cases and the retry's `messageId` (FR-A2A6 to FR-A2A10) | Worker B (`packages/a2a/**`) | T4 (so D1) |
| T6 | Only after a yes to Q1: the `live responses` case of `scripts/ci-local.sh` (a gate change decided by ADR 0011, section 5), `test/live/responses.live.ts`, the session run by the maintainer, cassettes under `test/cassettes/live-m7/` and their offline replay test; README updated with what it found | Coordinator (`scripts/ci-local.sh`, `packages/provider-openai-compatible/test/live/responses.live.ts`, `packages/provider-openai-compatible/test/cassettes/live-m7/**`) | T2 |
| T7 | READMEs and root README (D-2), changesets, glossary sync; **Status:** `in exit`; independent judge; milestone report with the roadmap amendment and Q1's outcome | Coordinator | T2 to T5 (T6 if run); if D1 is refused, T2 and the new ADR's tasks |

Rules:

- **No core change.** A task that finds it needs a core, `hitl` or `testing` line stops and reports (ADR 0011, section 12).
- **Parallelism.** After T1: T2 and T3 in parallel; T4 after T3, T5 after T4. Paths are disjoint: Worker A never touches `packages/a2a/**`, Worker B never touches the provider.
- **Cassettes.** Only T2 writes the hand-written Open Responses cassettes; only T6 writes `live-m7`; no other cassette changes.
- **No live request to a provider** outside T6, and T6 only with the maintainer's yes and his key.
- **Commits.** One commit per task, with a DCO sign-off.
- **Review.** A limited self-review per task; the epic review is T7's independent judge (rubric `slice-acceptance` v1.1.0, weighted mode); M7 exits after it and the maintainer's acceptance.
- **Stop budget.** At most three correction attempts per task, then report.

## M8 — specification

**Status:** done (accepted by the maintainer on 2026-12-02 at 21:40, after the independent judge: accept with findings, 86/100, findings fixed with tests). Before that: in exit (2026-12-02, 20:50: T2 to T7 committed, D-1 to D-3 written; the independent judge next). Before that: approved (agent, under the delegation of 2026-11-29 (19:33), on 2026-12-02 at 13:11), after an independent review ("revise": B1 to B5, I1 to I7, M1 to M7, all applied) and its delta review ("approve with changes": C1 to C8 applied) of this specification and [ADR 0012](../decisions/0012-open-model-boundary.md). P1 was answered yes by the maintainer (this milestone before 1.0, which becomes M9). P2, P3 and P4 answered yes at 13:19: the provider package is renamed `@lugos/provider-http` (T3a), the Messages API's owner may be named as the format's owner, and T7's live sessions are approved.

The design decisions are in [ADR 0012](../decisions/0012-open-model-boundary.md), with their primary sources.

### Goals

- **G1.** A new wire format is added as an adapter, without changing the core or another package: measured on the Messages model, written after the core change.
- **G2.** State a model must get back (thinking blocks and their signatures, encrypted reasoning items) crosses the port as *provider data*, replayed unchanged to the adapter that produced it and to no other.
- **G3.** `provider.messages(modelId, { maxTokens })` speaks the Messages API, version `2026-10-21`, with the provider's credentials, retries, errors and SSE reader.
- **G4.** Any endpoint works: a base URL with a query, any header scheme, expiring tokens, signing, no key; a hand-written `ModelPort` drives an agent.
- **G5.** A caller attaches their own user id and agent id to model calls (headers or body fields, per run) and to traces (`gen_ai.agent.id`, run attributes); lugos never sets one itself.

### Non-goals

ADR 0012, section 10: a thinking option, cache marks, citations, server tools, images and documents, batch and token counting, `pause_turn` continuation; reasoning text as an event; any default or automatic identity; a format registry. Any network access in tests; live sessions are not exit criteria.

### Criteria

Every test is offline under `denyNetwork`, with scripted models and fixed clocks and ids. *The Messages cassettes* are hand-written `recordReplay` cassettes in the Messages API wire format under `packages/provider-http/test/cassettes/messages-*/`, for `baseURL` `https://api.example.invalid/v1` and `apiKey: () => 'test-key'`, with short ids (`msg_1`, `toolu_1`) and the secret-scan rules of M7. *A recording fetch* answers from a script and keeps each `Request`. *(Amended 2026-12-02, T3a: the package path renamed.)*

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-PD1 | A scripted model whose first reply is a `provider-data` part (`source: 's/p:m'`, `data: { sig: 'x' }`), text and a tool call, then a final text | The agent runs | The second model call's history holds the assistant message with the provider-data part first, then the text, then the tool call, `data` deep-equal to what was streamed; no event carries it | T2 |
| FR-PD2 | The run of FR-PD1 interrupted for approval after the first reply, serialized, then resumed in a new agent | The resumed run's next model call | Its history holds the same provider-data part, unchanged | T2 |
| FR-PD3 | A `ModelRequest` whose history holds an assistant message with provider-data parts from `open-responses/p`, `messages/p` and `other/p`, then text and a tool call | The chat, Open Responses and Messages models of provider `p` each build their body | The Open Responses body holds only the `open-responses/p` item, the Messages body only the `messages/p` block, the chat body none; the text and the tool call are in all three | T3, T4 |
| FR-PD4 | The run of FR-PD1, traced by `tracedAgent` with `content: 'span'` | The run ends | No event and no span attribute holds the provider data's `data`; the first step's `afterModel` reply and the second step's `afterModel` `ctx.messages` do hold it | T2, T5 |
| FR-PD5 | A history whose assistant message holds a provider-data part before its text and two tool calls | A run resumes from the reply checkpoint (`transition.ts:280-286`), and another resumes with the pending batch of that reply (`run-state.ts:170-179`) | Each recovers exactly the two tool calls, the provider-data part neither dropped from the history nor taken as a call; nothing throws | T2 |
| FR-OR12 | An Open Responses cassette whose output holds a `reasoning` item with `id`, `summary`, `content` and `encrypted_content`, then a `function_call`; a second one whose `reasoning` item has no `encrypted_content`; `body: { include: ['reasoning.encrypted_content'] }` | Two steps run on each | The first yields one `provider-data` part (`source: 'open-responses/p'`); its second request's `input` holds `{ type: 'reasoning', summary, encrypted_content }`, without `id` or `content`, before the `function_call` item, and its first request holds the caller's `include`; the second cassette yields no provider-data part and sends no reasoning item | T3 |
| FR-OR13 | *(Added 2026-12-02 by the maintainer's decision after T7; ADR 0012, amendment "raw reasoning text".)* An Open Responses cassette whose `reasoning` item has raw `reasoning_text` content, an empty `summary` and no `encrypted_content`, then a `function_call`; `reasoningText: true`, no `include` | Two steps run; the same cassette's first step runs on a model without the option; a request is built, with and without the option, from provider data holding both `encrypted_content` and `content`; a non-boolean `reasoningText` | With the option: one `provider-data` part, and the second request's `input` holds `{ type: 'reasoning', summary: [], content }`, without `id`, before the `function_call` item, its first request holding no `include`. Without it: no provider-data part; the built request keeps `encrypted_content` and drops `content`. A non-boolean throws `LugosConfigError` | T7 |
| FR-MSG1 | `messages('m', { maxTokens: 512 })` over Messages cassettes written for `modelPortContract`'s scenarios, the tool-call scenario's cassette holding a `thinking` block before its `tool_use` | Each contract case runs | Every case passes; the id is `p:m` | T4 |
| FR-MSG2 | A request with two system messages, user text, an assistant tool call, a tool result (one failure value), a named tool choice, a JSON response format, `maxOutputTokens: 100`, `temperature: 0.2` and `seed: 7` | The body is built | `system` holds both system texts in order; the tool result is a `tool_result` block in a `user` message with `is_error: true` for the failure; `tool_choice` is `{ type: 'tool', name }`; `output_config.format` holds the schema; `max_tokens` is 100; no `temperature`, no `seed`; `anthropic-version: 2026-10-21` and `Authorization: Bearer test-key` are sent, the version even when the caller's headers set another | T4 |
| FR-MSG3 | `messages('m', {})`, `messages('m', { maxTokens: 0.5 })` | The model is built | Each throws `LugosConfigError` | T4 |
| FR-MSG4 | A cassette whose content is a `thinking` block (deltas and a `signature_delta`), a text block, a `redacted_thinking` block, a `tool_use` block whose `partial_json` arrives in three deltas, a `thinking` block and a second `tool_use` block with no `input_json_delta` | The stream is read, then a second step runs | Three `provider-data` parts, a `text-delta` per delta and two `tool-call` parts, the second with input `{}`; the second request's assistant message holds, in this order, the thinking block, the text, the redacted block, the first `tool_use`, the second thinking block and the second `tool_use`, each thinking block unchanged | T4 |
| FR-MSG5 | Cassettes ending with each `stop_reason` (`end_turn`, `stop_sequence`, `tool_use`, `max_tokens`, `model_context_window_exceeded`, `refusal`, `pause_turn`), and one cut before `message_stop` | Each is read | `stop`, `stop`, `tool-calls`, `length`, `length`, `content-filter`, `interrupted` with `raw: 'pause_turn'`, and `interrupted` | T4 |
| FR-MSG6 | A cassette whose `message_start` reports `input_tokens: 10`, `cache_creation_input_tokens: 20`, `cache_read_input_tokens: 30`, and two `message_delta` events with `output_tokens` 5 then 12; a second whose cache counts are `null` | Each stream is read | `usage` is `{ inputTokens: 60, outputTokens: 12, cachedInputTokens: 30, cacheWriteInputTokens: 20 }`, then `inputTokens: 10` with no cache key (amended during M12 T3, decisions 3 Dec, "M12 T3 provider-http usage") | T4 |
| FR-MSG7 | A cassette with `ping`, a `citations_delta`, an unknown event type, then an `error` event | The stream is read | The unknown events produce no part; the `error` event produces one `error` part, last | T4 |
| FR-MSG8 | *(Added 2026-12-02 by the maintainer's decision after T7; ADR 0012, amendment "output_config through body".)* `body: { output_config: { effort: 'high' } }`; a static `body` setting `output_config.format`; a `body` callback returning it | A model call with a JSON response format and one without; the model built with the static body; a model call with the callback | The first request's `output_config` is `{ effort: 'high', format }`, the second's `{ effort: 'high' }`; the static body throws `LugosConfigError` naming `output_config.format`; the callback ends the model call with an `error` part carrying a `LugosConfigError` | T7 |
| FR-EP1 | `baseURL` `https://h.example.invalid/x?api-version=2024-10-21`, a recording fetch | A chat model call | The request URL is `https://h.example.invalid/x/chat/completions?api-version=2024-10-21`; a `baseURL` with a fragment throws `LugosConfigError` | T3 |
| FR-EP2 | A recording fetch; providers with `headers: { 'api-key': 'k' }` and no `apiKey`, with an `apiKey` callback that returns `t1` then `t2` across a 503 and a retry, with no credential at all, and with a signing `fetch` that adds a header computed from the final body | One model call each | The first request has `api-key` and no `authorization`; the retry carries `Bearer t2`; the third has no `authorization`; the signing fetch sees the body that is sent, provider data and `body` fields included | T6 |
| FR-EP3 | A `ModelPort` written in the test in about 20 lines, importing nothing from a provider package | `modelPortContract` runs on it, then an agent runs one tool call with it | Every case passes; the run ends `end` | T6 |
| FR-ID1 | `body: { safety_identifier: 'h1', metadata: { tenant: 't' } }` on the provider, `body: () => ({ safety_identifier: 'h2' })` on the model | A chat and an Open Responses model call | Each body holds `safety_identifier: 'h2'` and `metadata: { tenant: 't' }` beside the fields the model sets | T3 |
| FR-ID2 | A provider with a static `body: { model: 'other' }`; a model whose `body` callback returns `{ stream: false }`; a Messages model whose `body` callback returns `{ top_k: 5 }` | The first is built; the others make a model call | The first throws `LugosConfigError` naming `model`; each call ends with one `error` part carrying a `LugosConfigError` naming its field, `requestSent: false`, and nothing is sent | T3, T4 |
| FR-ID3 | One provider; two runs at once with per-run models whose `headers` and `body` carry `u1` and `u2` | Both run to the end | Every request of the first run carries only `u1`, every request of the second only `u2`; no event, `RunResult` or serialized state holds either | T6 |
| FR-OT7 | `tracedAgent(agent, { tracer, agentId: 'agent-7', runAttributes: () => ({ 'user.hash': 'h1', 'gen_ai.agent.name': 'x' }) })` | A run is traced | Every span has `gen_ai.agent.id: 'agent-7'`; the agent span (`invoke_agent`) has `user.hash: 'h1'` and keeps lugos's `gen_ai.agent.name`; without the options no such attribute exists | T5 |

### Roadmap exit criteria, traced

| Exit criterion (roadmap row M8, proposed) | Criteria |
|---|---|
| A third wire format added with no change outside its adapter, after the core change | FR-MSG1 to FR-MSG7, and exit evidence E-1 |
| Thinking and reasoning survive a tool loop and a resume | FR-PD1 to FR-PD5, FR-OR12, FR-OR13, FR-MSG4 |
| Any endpoint and caller-supplied identity, offline-tested | FR-EP1 to FR-EP3, FR-ID1 to FR-ID3, FR-OT7 |

### Exit evidence

- **E-1.** The commit of T4, which adds the Messages model after T2's core change, touches no path under `packages/` but `packages/provider-http/`, no file under `api/` but `api/provider-http.d.ts`, and nothing under `scripts/`. The judge checks it with `git show --stat` (the test images have no git, so it is not a test). *(Amended 2026-12-02, T3a: the package paths renamed.)*

### Deliverables

- **D-1.** `docs/context/wire-formats.md`: the field-by-field matrix of the three formats (ADR 0012, section 2).
- **D-2.** READMEs: core (provider data, and that hooks see it), provider (the Messages model, `body`, "Bring your own endpoint", identity as personal data, the reserved fields), testing, otel; the root README's packages table.
- **D-3.** Glossary rows: *provider data*, *wire format*, *Messages model*, *caller identity*.

### Non-functional requirements

- **NFR-1.** Every reader of assistant parts handles provider data, by test: the core's tool-call extraction and its two resume paths (FR-PD5), the three mappings (FR-PD3), testing's contracts (FR-MSG1, whose tool-call cassette holds a thinking block); `otel`, `evals`, `hitl` and `ag-ui` fold events, which never carry it (FR-PD4). FR-PD4's span half and FR-PD5 are guards: the current filters already ignore unknown parts, so they may pass before any code change, and T2's report says so.
- **NFR-2.** API snapshots change only by ADR 0012's additions.
- **NFR-3.** Sizes: core at most +40 lines (stop and report at 2,103); `provider-http` ≤ 1,500 *(raised to 1,550 by the maintainer on 2026-12-02, after FR-OR13 and FR-MSG8)*; `testing` ≤ 1,380; `otel` ≤ 400; other targets unchanged.
- **NFR-4.** No new package, dependency or graph edge.

### Pending maintainer decisions

P2 to P4 of ADR 0012, section 11. P1 was answered yes on 2026-12-02.

### Tasks

| Task | Content | Owner (exclusive paths) | Depends on |
|---|---|---|---|
| T1 | ADR 0012 and this specification: independent review, delta review and approval; the size targets of NFR-3 (`size.ts` and its test); glossary; decisions.md; Beads tasks | Coordinator | P1 (answered) |
| T2 | Core provider data; `testing`'s provider-data support and scenario (FR-PD1, FR-PD2, FR-PD4's core half, FR-PD5) | Worker A (`packages/core/**`, `packages/testing/**`) | T1 |
| T3a | P2: rename `@lugos/provider-openai-compatible` to `@lugos/provider-http`, `openAICompatible` to `httpProvider` (package, imports, examples, READMEs, glossary, `dependency-graph.json`, `size.ts` and its test, API snapshot, typecheck and build lists, coverage, changeset); no behaviour change, every gate green | Coordinator | T2 |
| T3 | Provider: the URL fix, `body`, Open Responses reasoning items as provider data (FR-EP1, FR-ID1, FR-ID2, FR-OR12, FR-PD3's Open Responses half) | Worker B (`packages/provider-http/**`) | T3a |
| T4 | Provider: the Messages model, in one commit meeting E-1 (FR-MSG1 to FR-MSG7, FR-PD3's Messages half, FR-ID2's Messages case); its report gives the format facts the matrix needs | Worker B | T3 |
| T5 | `otel`: `agentId` and `runAttributes` (FR-OT7, FR-PD4's span half) | Worker C (`packages/otel/**`) | T2 |
| T6 | Endpoint matrix, hand-written port and concurrency tests (FR-EP2, FR-EP3, FR-ID3) | Worker C (`packages/testing/test/**`, `packages/provider-http/test/endpoints/**`) | T3 |
| T7 | P4 approved: live sessions, their cassettes and replay tests | Coordinator | T4 |
| T8 | Documentation (D-1, the matrix, to D-3), the milestone in exit, the independent judge, the report | Coordinator | T4 to T6 |

## M9 — specification

**Status:** done (accepted by the maintainer on 2026-12-02 at 20:04: "accept M9"; publication deferred: "do not publish to a stable release"). Before that: in exit (2026-12-02, 19:19: T2 to T9 committed, D-1 to D-5 written; the independent judge next). Before that: approved (by the maintainer on 2026-12-02 at 18:45: "approved, go ahead with T2"). Before that: proposed (2026-12-02, 18:44; M9 is outside the delegation, decisions, 12:57, 2 Dec). His answers of 18:40 (one fixed version group, union widening as minor, local publication) are built in. An independent review returned "revise" (B1, B2, I1 to I7, M1 to M6), all applied (decisions, 18:44).

The design decisions are in [ADR 0013](../decisions/0013-one-point-zero.md). The research behind them is the M9 research of 2026-12-02 (three read-only workers: packaging and release, API freeze, guides and standards).

### Goals

- **G1.** A developer who installs `@lugos/*` 1.0.0 knows what is public API and what each kind of change will cost them later: the boundary and the versioning rules are written, every type in a public signature can be named, and the `api/` snapshots are the type report.
- **G2.** A developer new to lugos can solve a task with each package by reading one guide, whose code is type-checked and run offline.
- **G3.** A reader sees in one table which version of each standard lugos follows, which parts it covers and does not, and which tests prove it; the table cannot drift from the code.
- **G4.** What npm installs is what was tested: the archives published are the files the `pack` stage built and tested; each holds its licence texts, its README, its SBOM and its built code, pins its `@lugos/*` dependencies exactly, and runs, installed, on Bun 1.4.5 and Node 22, 24 and 26.
- **G5.** Each package ships a reproducible CycloneDX SBOM whose every component has an allowed licence.
- **G6.** The maintainer can publish 1.0.0 from his machine by following a runbook, and nothing in the repository can publish on its own.

### Non-goals

- Narrowing the snapshots to the entry-point surface (ADR 0013, section 1); renaming exported functions; moving the durable desk out of `hitl`.
- Any feature ADRs 0010 to 0012 deferred (MCP OAuth and stdio, A2A streaming, thinking options, and the rest): they are additive, minor releases after 1.0.
- npm provenance; publishing from CI; a documentation website; translations of the guides.
- The publication itself is not a test: T11 is the maintainer's action, after acceptance and with his yes on the day.

### Criteria

Every test is offline under `denyNetwork`. *The archives* are the outputs of `bun scripts/pack.ts`, run in the pinned Bun image, for the 13 packages, kept in the git-ignored `.pack/` with a `SHA256SUMS` file. *The scratch install* is `node_modules/.cache/lugos-pack/` (ADR 0013, section 5): `node_modules/@lugos/<name>` is each archive extracted, and each third-party runtime dependency named in an extracted manifest is a link to its store directory under `node_modules/.bun/`, located from `bun.lock`.

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-API1 | The `api/` snapshots; then a snapshot with one planted case at a time: an entry point's exported function whose parameter type is a module-local type, and one whose return type is exported by its module but not re-exported by the entry point | `check-api` runs its reachability check | It passes on the snapshots (before T2 it fails, naming at least `DeskOptions` in `hitl`, `Fetch` in `a2a` and `mcp`, `ApprovalPredicate`, `UsageEvent` and `Step`); each planted case fails, naming the package, the exported declaration and the type | T2 |
| FR-API2 | The changesets configuration | It is read | `fixed` holds one group with the 13 package names, and only them | T7 |
| FR-API3 | A scratch copy of the repository with `changelog: false`, the manifests at their current version and the pending changesets (amended by the maintainer at acceptance, 2026-12-02 20:27: the first release is 0.9.0, not 1.0.0; until then, the manifests at `0.0.0` and one changeset bumping the 13 packages `major`) | `changeset version` runs offline in the Bun image | Every manifest reads the one next version that the highest pending bump gives (`1.1.0` from `1.0.0` and a `minor` changeset); every internal dependency stays `workspace:*` | T9 |
| FR-STD1 | `docs/standards.md` and the code at the candidate | The table is read | It has one row per standard of ADR 0013, section 4, each with a version, a role, parts covered, parts not covered and at least one evidence path that exists; each pinned version equals the value read from its source: `GEN_AI_SEMCONV` (`packages/otel/src/domain/spans.ts`), `VERSION` (`packages/mcp/src/runtime/connect.ts`), the `A2A-Version` literal the conformance test asserts (`packages/a2a/test/conformance/versions.test.ts`), the `@ag-ui/core` range (`packages/ag-ui/package.json`), the A2UI `version` (`packages/a2ui/src/domain/common-types.ts`), the Open Responses fixture's directory name (`packages/provider-http/test/fixtures/`), `MESSAGES_VERSION` (`packages/provider-http/src/mapping/messages-request.ts`) and the `@standard-schema/spec` range (`packages/core/package.json`) | T4 |
| FR-STD2 | The table with one planted drift at a time: a version changed, an evidence path renamed, a row removed | The check runs | It fails, naming the row and the difference | T4 |
| FR-GD1 | `docs/guides/` | It is listed | It holds one guide per package (15 files; amended during M13 T5, decisions 3 Dec, "M13 T5"; 14 files, amended during M12 T5, decisions 3 Dec, "M12 T5 models package"), each with the sections of ADR 0013, section 3 (the problem, a complete program, the steps, failure cases, next guide) and linked from its package README by an absolute repository URL | T5a, T5b, T5c |
| FR-GD2 | The guides' `ts` blocks; a guide with a planted type error | `check-readme` runs | The guides type-check; the planted error fails the check, naming the guide and the block | T5a |
| FR-GD3 | The guides' blocks tagged `ts runnable`, at least one in every guide (scripted models, cassettes and in-memory servers stand in for the network) | `examples/readme-blocks.test.ts` runs them under `denyNetwork` | Each block completes; a planted outbound request fails it | T5a, T5b, T5c |
| FR-PK1 | The archives | Each is listed | Each holds `package.json`, `README.md`, `LICENSE`, `LICENSE.fr`, `sbom.cdx.json` and `dist/index.js` with its declarations; none holds a test file, a `.tsbuildinfo` or a `src/` file; `LICENSE` and `LICENSE.fr` are byte-identical to the repository root's | T7 |
| FR-PK2 | The archives' `package.json` | Each is read | None holds `private` or a `workspace:` range; every `@lugos/*` dependency is pinned exactly to the group's version; `publishConfig.access` is `public`; `license` is `CECILL-C`; `keywords` is a non-empty list holding `lugos` | T7 |
| FR-PK3 | `pack.ts` with one planted fault at a time: `LICENSE.fr` removed from a package's `files`, a `workspace:*` left in a packed manifest, a test file in `dist` | It runs | It fails, naming the package and the fault | T7 |
| FR-PK4 | The scratch install; a smoke program that, from each extracted archive's directory, imports every third-party runtime dependency of its packed manifest, then imports every `exports` entry of the 13 packages and runs one agent with one tool on a scripted model; then the same with one dependency link removed | It runs on Bun 1.4.5 and on Node 22, 24 and 26, in the pinned images | Every import resolves inside the scratch install (the resolved path is checked), not to `packages/`; the run ends `end` with the tool's result in its output, on all four runtimes; with the link removed it fails naming the package and the dependency | T8 |
| FR-SB1 | `bun scripts/sbom.ts @lugos/mcp`, run twice in the Bun image; a vendored excerpt of the CycloneDX 1.6 JSON schema (required properties and enumerations of `bom`, `metadata`, `component`, `dependency`, `license`), with its source and licence | Both outputs are compared and checked against the excerpt | They are byte-identical, hold no timestamp, and satisfy the excerpt; `metadata.component` names `@lugos/mcp` and its version; `components` equals the expected set written in the test from `bun.lock` (the closure of ADR 0013, section 6), each with name, version, `purl` and the SPDX licence read from that version's own `package.json`; `dependencies` gives the graph | T6 |
| FR-SB2 | The 13 closures computed in memory from `bun.lock`; then one with a planted component whose licence is outside the allow-list | The licence check runs (in `check`) | It passes, then fails naming the package, the component, its version and its licence | T6 |
| FR-RL1 | `scripts/`, `.github/workflows/` and the `package.json` scripts; then one planted case at a time: a workflow `run:` line `npm publish`, a `package.json` script `bun publish`, a `spawn` in a script whose argument list holds `publish` | The no-publish check runs | It passes, then fails on each planted case naming the file and line. *Invokes* means: a spawn or exec argument list, a workflow `run:` line or a `package.json` script; text that `pack.ts` prints and documents are not invocations. `pack.ts` prints the publish commands in dependency order, core first, each with its archive's shasum | T9 |

### Roadmap exit criteria, traced

| Exit criterion (roadmap row M9) | Criteria |
|---|---|
| API frozen (type report) | FR-API1 to FR-API3, the `api/` snapshots (existing `check`), D-1 |
| Guides for each package | FR-GD1 to FR-GD3 |
| A standards conformance table | FR-STD1, FR-STD2 |
| `LICENSE` and `LICENSE.fr` in every npm archive | FR-PK1 to FR-PK3 |
| Tested on Node 22, 24 and 26 and on Bun | FR-PK4, and the existing test stages on the sources |
| SBOM and licences clean | FR-SB1, FR-SB2, and the existing licence check |
| npm publication with approval | FR-RL1, D-3, then T11 by the maintainer |

### Deliverables

- **D-1.** `docs/versioning.md`: the public API boundary, the change table, the default-branch rule, the Development-attribute rule and the deprecation rule (ADR 0013, sections 1 and 2); linked from the root README and `packages/AGENTS.md`, whose "breaking changes are allowed during `0.x`" line is replaced.
- **D-2.** `docs/standards.md` (FR-STD1) and the 15 guides (FR-GD1; amended during M13 T5, decisions 3 Dec, "M13 T5"; 14, amended during M12 T5, decisions 3 Dec, "M12 T5 models package").
- **D-3.** `docs/releasing.md`: the runbook of ADR 0013, section 7, including the check that each `CHANGELOG.md` holds the pending changesets after `changeset version` (on the host, which has git).
- **D-4.** The root README: roadmap, packages table with links to the guides, the standards table link.
- **D-5.** Glossary rows: *public API*, *type report*, *guide*, *conformance table*, *SBOM*, *archive*.

### Non-functional requirements

- **NFR-1.** Size targets unchanged: no package grows by more than 10 non-test lines (T2's exports); `scripts/` are not counted.
- **NFR-2.** No new dependency, package or graph edge. The CycloneDX document is written by `sbom.ts`; the archives are made by `bun pm pack`.
- **NFR-3.** API snapshots change only by T2's added exports, each with a changeset.
- **NFR-4.** The `pack` stage chains the pinned images (build, SBOMs and archives in the Bun image; the smoke in the Bun image and in each Node image), runs offline after the install stage, and takes under 5 minutes on the local machine (measured, reported in T8).
- **NFR-5.** Public documents (guides, `standards.md`, `versioning.md`, `releasing.md`) name no other agent framework, vendor or provider host, except the Messages API's owner; they never call lugos "OSI-approved".
- **NFR-6.** `.pack/`, `node_modules/.cache/` and each package's `sbom.cdx.json` are git-ignored and excluded from Biome; nothing generated is committed.

### Pending maintainer decisions

The approval of this specification and of ADR 0013. Publication (T11) needs his yes on the day.

### Review

A limited self-review per task (small-task mode). The epic review is T10's independent judge in a fresh context (rubric `slice-acceptance` v1.1.0, weighted mode), blocked by every task from T2 to T9; M9 exits after it and the maintainer's acceptance; T11 follows acceptance.

### Tasks

| Task | Content | Owner (exclusive paths) | Depends on |
|---|---|---|---|
| T1 | ADR 0013 and this specification: the independent review, the maintainer's approval; decisions.md; glossary rows; the Beads epic and tasks | Coordinator | — |
| T2 | The reachability check in `check-api` (FR-API1) seen failing, then every reported type exported from its entry point; the snapshots and a changeset | Worker A (`scripts/lib/api.ts`, `scripts/test/api.test.ts`, `packages/*/src/index.ts`, `api/`, `.changeset/`) | T1 |
| T3 | `docs/versioning.md` (D-1) and the `packages/AGENTS.md` line | Coordinator | T1 |
| T4 | `docs/standards.md` and its check (FR-STD1, FR-STD2), added to the root `check` script | Worker B (`docs/standards.md`, `scripts/lib/standards.ts`, `scripts/check-standards.ts`, its test, the root `package.json`) | T1 |
| T5a | The guide gate: `check-readme` and `readme-blocks.test.ts` extended to `docs/guides/` (FR-GD2, FR-GD3's runner); the core, testing, tools and provider-http guides | Worker C (`scripts/lib/readme.ts`, `examples/readme-blocks.test.ts`, those four guides, their READMEs' link lines) | T2 |
| T5b | The rag, hitl, evals, ag-ui and a2ui guides | Worker C (those guides and link lines) | T5a |
| T5c | The elysia, mcp, otel and a2a guides; FR-GD1's listing test | Worker C (those guides and link lines, the listing test) | T5b |
| T6 | `scripts/sbom.ts`, the closure computed from `bun.lock` with licences from each version's `package.json`, the vendored schema excerpt, and the per-package licence check in `check-licences` (FR-SB1, FR-SB2) | Worker D (`scripts/sbom.ts`, `scripts/lib/sbom.ts`, `scripts/check-licences.ts`, `scripts/lib/licences.ts`, their tests and fixtures) | T1 |
| T7 | Manifests (`private` removed, `publishConfig`, `keywords`, `sbom.cdx.json` in `files`), the fixed group (FR-API2), `.gitignore` and Biome exclusions (NFR-6), `scripts/pack.ts`, which builds, writes each SBOM, packs into `.pack/` and writes `SHA256SUMS`, and its checks (FR-PK1 to FR-PK3) | Worker D (`packages/*/package.json`, `.changeset/config.json`, `.gitignore`, `biome.json`, `scripts/pack.ts`, `scripts/lib/pack.ts`, their tests) | T2, T6 |
| T8 | The scratch install, the smoke program and the `pack` stage in `ci-local.sh` and CI, chaining the images (FR-PK4, NFR-4) | Worker D (`scripts/ci-local.sh`, `.github/workflows/ci.yml`, `scripts/lib/workflow.ts` if the stage list is checked, `scripts/test/pack/**`) | T7 |
| T9 | The 1.0 changeset and its scratch-copy test (FR-API3); the no-publish check (FR-RL1); `docs/releasing.md` (D-3) | Coordinator | T7, T8 |
| T10 | D-4, D-5, the milestone in exit, the independent judge, the report | Coordinator | T2 to T9 |
| T11 | After acceptance and the maintainer's yes: the runbook (`changeset version` on the host, commit, `scripts/ci-local.sh all`, publication of exactly the `.pack/` archives whose shasums match, the tag) | Maintainer, with the coordinator | T10 |

## M10 — specification

**Status:** done (accepted by the maintainer on 2026-12-03: "validated", with F6, after the independent judge: accept with findings, 70/100, findings fixed with tests). Before that: in exit (since 2026-12-03, 05:10: T1 to T7 done, independent judge accept with findings 70/100, findings fixed except F6, the maintainer's); approved by the maintainer on 2026-12-02 at 21:19 (his request, pasted as the specification: "Lance un challenge adversarial sur les 13 paquets de lugos, avec des sous-agents distincts. Objectif : une suite de tests minimale qui documente les usages du SDK et favorise son adoption…").

**Goal.** A minimal test suite that documents how to use each package, so that a new user learns lugos from its tests. The functional scope does not change: no new feature, no new dependency without the maintainer's yes. Existing tests may be deleted, merged or rewritten when they do not serve the goal, under the guards below.

**Non-goals.** No new public API; no change of the coverage thresholds, the criteria of accepted milestones, the contract suites of `@lugos/testing` or the standards conformance suites, except to rewrite their tests in the usage format.

**Terms.** A *usage test* lives in `packages/<package>/test/usage/`, imports lugos only through `@lugos/*` (as an application does: the built entry points in the repository, the installed archives in the `pack` stage), runs offline with `@lugos/testing`, and reads as a complete program whose name is a Given/When/Then title. An *internal test* imports a package's sources; it stays only when it guards an invariant that no public seam shows. A *fault catalogue* (`scripts/faults/<package>.json`) lists planted faults, each a unique source replacement with the guarantee it breaks.

### Criteria

| ID | Given | When | Then |
|---|---|---|---|
| FR-USE1 | The usage tests of every package and each package's `test/usage/exclusions.json` | `check-usage` runs | It reports, per package and entry point, each export used by at least one usage test, excluded with a reason, or neither; it fails naming the package and the export for each one in neither |
| FR-USE2 | A usage test with a relative import, an import of a `src/` path or of a `@lugos/*` path outside an entry point | `check-usage` runs | It fails naming the file, the line and the import |
| FR-USE3 | A fault catalogue and a package | the fault runner runs | Each fault is planted alone, the package rebuilt and its tests run; the report lists each fault caught or survived with the names of the failing tests; a fault whose `find` text is missing or not unique is refused; afterwards the sources and `dist/` are as before |
| FR-USE4 | The baseline report of each catalogue, run on the suite before any change, and the report on the final suite | they are compared | Every fault caught before is caught after |
| FR-USE5 | The final reports and `check-usage` | the minimality report runs | Every test is listed with the faults it alone catches and the exports it alone covers; a test with neither is merged or deleted, or kept with a recorded reason (a criterion ID it carries, a regression it guards, a contract case) |
| FR-USE6 | The installed archives of the `pack` stage | the usage tests run there on Bun and on Node 22, 24 and 26 | They pass, importing lugos from the archives only |
| FR-USE7 | A fresh agent given only the usage tests (no `src/`, no README, no guide) and a list of user tasks | it writes a program for each task | Each program is run offline; the success rate is reported, and each failure is traced to a usage test that was missing or unclear and fixed |
| FR-USE8 | Each package README | it is read | It links its usage tests |

### Guards and deliverables

- **G-1.** A test is removed only if every fault it caught is still caught by the final suite (FR-USE4) and every criterion ID it carried is carried by another test (`check-criteria` stays green).
- **G-2.** Regression tests of fixed defects stay, rewritten if useful; the contract suites, the conformance suites, `denyNetwork` and the core coverage thresholds (90 % of lines, 85 % of branches) do not go down.
- **D-1.** A registry per package, `docs/context/usage/<package>.md`: each existing test kept, rewritten, merged or deleted, with the reason, the faults replanted and its replacement; the test counts before and after.
- **D-2.** The baseline and final fault reports, the export coverage report, the minimality report and the cold-reader report, in `docs/context/usage/`.
- **D-3.** An independent final judgment, rubric `slice-acceptance` v1.1.0, with a score.

### Tasks

| Task | Does | Owner | After |
|---|---|---|---|
| T1 | `check-usage` (FR-USE1, FR-USE2), the fault runner (FR-USE3), this specification | Coordinator | — |
| T2 | Per package, a baseline agent writes the fault catalogue and runs it on the current suite | One agent per package | T1 |
| T3 | Per package, a writer maps user tasks to exports, guides and tests, writes the usage tests, rationalises the existing tests and writes the registry | One agent per package, other than T2's | T2 |
| T4 | Per package, a challenger, other than the writer, attacks the suite and replays the catalogue; the writer answers once | One agent per package | T3 |
| T5 | Integration: the `pack` stage runs the usage tests (FR-USE6), `check-usage` joins `check`, FR-USE4 and FR-USE5 reports | Coordinator | T4 |
| T6 | The cold reader (FR-USE7) | Fresh agent | T5 |
| T7 | Independent judgment (D-3) | Fresh agent | T6 |

## M11 — specification

**Status:** done (accepted by the maintainer on 2026-12-03: "oui, accepte M11", after the independent judgment: revise 74/100, findings fixed with tests, then a delta judgment: accept with findings 90/100). Before that: in exit (2026-12-03: T1 to T8 committed, 25 of 25 criteria covered). Approved on 2026-12-03; proposed and revised the same day after two independent reviews. The first gave verdict "revise", with B1 to B3, I1 to I6 and M1 to M14. Its delta review also gave "revise": three findings partly fixed, then B4 to B7, I7 to I9 and M15 to M23. All are applied. The maintainer approved it on 2026-12-03 together with [ADR 0014](../decisions/0014-evaluation-loop.md), including the evals size target of 1,400 lines. Epic `lugos-5j4`. The research (the seams of the 0.9.0 code, standards and published evidence) and the review are private, in `docs/context/local/m11/`. ADR 0014 holds the shapes, formulas and decision rules that the criteria below cite.

### Goals

- **G1.** A finished run becomes a dataset case that replays through `runGoldenSet`.
- **G2.** Runs are scored:
  - on their tool calls;
  - by a judge scorer on the caller's model;
  - by heuristics;
  - over several trials;
  - over the whole report.
- **G3.** Scores become feedback records that open tools display through the OpenTelemetry evaluation event, with no content by default.
- **G4.** Two reports can be compared with paired statistics.
- **G5.** Production runs are scored without the run's stream awaiting the scoring, and without failing the run.

### Non-goals

- **NG1.** No change to the core (zero lines).
- **NG2.** No new dependency.
- **NG3.** No storage, no file access and no timer. evals reads no clock and no randomness: the caller passes them in. A judge scorer passes the caller's `clock` and `ids` to `defineAgent`; without them, the core's replaceable defaults apply.
- **NG4.** No default rubric, judge model, judge budget, sampling rate, bootstrap resample count or threshold. These are the caller's policies.
- **NG5.** No review UI and no annotation queue.

### Criteria

| ID | Given | When | Then |
|---|---|---|---|
| FR-EVL0 | The existing usage golden sets, with no new option | `runGoldenSet`, `formatReport` and `checkThresholds` run | The output is deep-equal to 0.9.0's, and `examples/golden-live` still passes against its recorded `report.json` (ADR 0014 §2) |
| FR-EVL1 | A run's input, id and events, ended with stop reason `end` | `caseFromRun` | The case holds the input, `expected.output` and `expected.trajectory`, in call order. A tool call whose input is not JSON becomes `{ name, raw }`. An empty input throws `LugosConfigError`. |
| FR-EVL2 | An ended durable `RunRecord` of a conversation run with two stored exchanges | `caseFromRun({ record })` | The input is the run's own (`state.conversation.input`), not a stored exchange's. The id defaults to `runId`. The system message is never copied. |
| FR-EVL3 | Events ending in `run.error`, a record with `end.error`, a stop reason `max_steps`, no `run.finished`, or a record whose status is `running` or `interrupted` | `caseFromRun` | It throws `LugosConfigError`, naming the stop reason or the error code |
| FR-EVL4 | Generated cases | `formatCases`, then `readCases` | The cases read back deep-equal (property test) |
| FR-EVL5 | A case built from a recorded run | It replays through `runGoldenSet` with a `fakeModel` scripted for the same tool calls, scored by `trajectoryMatch({ order: 'same' })` | The score is 1. Changing one tool name, or one argument, gives 0. |
| FR-EVL6 | The trajectory decision table that follows these criteria (each row one test) | `trajectoryMatch` scores | Each row's score holds. An override wins over the global mode. A case without `expected.trajectory` is not scored, with code `not_applicable`. |
| FR-EVL7 | `judgeScorer` on a `fakeModel` that replies in the schema, with a score, then with a label | A case is scored | The score is the reply's score, or the label's mapped score. `explanation` holds the reasoning, `label` the label and `usage` the judge's usage. The request's only system text is the rubric. The input, the actual output and `expected.output` appear only in the user message. `toolChoice` is `'none'`. |
| FR-EVL8 | A judge reply that is not JSON, then one outside the schema; a judge run that ends on its budget; a model error; a reply with a tool call | A case is scored | Not scored, with code `output_invalid` for the first two and `judge_failed` for the others. Never 0. The report does not reject. |
| FR-EVL9 | `pairwiseJudge` replies that agree across both orders, that disagree, and where one order is invalid | `compare` runs | Agreement gives the verdict; disagreement gives `'tie'`; an invalid order gives not scored. `raw` holds both verdicts mapped back: the second request shows the candidate first, and its "first" maps to `'candidate'`. `pairwiseScorer` scores candidate as 1, tie as 0.5 and baseline as 0. |
| FR-EVL10 | Label pairs forming the 2×2 table of ADR 0014 §7; then pairs with p_e = 1; then a duplicate id | `agreement` | Percent agreement and κ equal the reference values (0.7 and 0.4). κ is `null` when p_e = 1. A duplicate id throws `LugosConfigError`. |
| FR-EVL11 | A case's scores (scored, not scored with a code, and with a label), a run id, a fixed clock and a `link` | `feedbackFrom`, then `formatFeedback` | One JSON-safe record per scorer. `at` comes from the clock and `link` fills the correlation ids. A not-scored result gives `error` (its code) and `reason`, never `value: 0`. |
| FR-EVL12 | Feedback records with an explanation, an error and a response id | `evaluationEvent` (`@lugos/otel`), with default options, then with `content: 'event'` | The name is `gen_ai.evaluation.result`, and the attribute names come from a fixture copied from the v0.1.0 tag. With default options no attribute holds the explanation or the reason. `error.type` is one of the four codes, and any other value gives `_OTHER`. `gen_ai.agent.id` is never set. |
| FR-EVL13 | `runGoldenSet` with `trials: 5` | It runs | Each case runs 5 times. The per-case stats and the suite stats follow the ADR 0014 §7 formulas. The tests use the reference values of §7, written as constants and never computed by the code under test. With `trials: 1` passed explicitly, the Wilson interval is present; with `trials > 1` it is absent; with no option, `suite` is absent (FR-EVL0). |
| FR-EVL14 | The same golden set with `concurrency` 4 and 16, whose runs finish in reverse order, each case's agent with its own id source (`sequentialIds(case.id)`), and with `runIds: true` | It runs | The reports are deep-equal to the one with `concurrency: 1`. At most `concurrency` runs or scorings are in flight at once (asserted with a counter). |
| FR-EVL15 | A raw scorer that throws an `Error`; then a `LugosConfigError`; then a `run` whose iterable throws | `runGoldenSet` | The first case is not scored with code `scorer_failed` and the other cases are scored; the second and third reject, after the in-flight runs settle |
| FR-EVL16 | Two reports with paired, unpaired and tied cases | `compareReports` | Mean differences, the improved and regressed cases, unpaired ids listed apart, and the sign-test p-value equal the reference values of ADR 0014 §7. The bootstrap interval is present only with `random` and `resamples`, and the same `random` sequence gives the same interval. `formatComparison` is deterministic. |
| FR-EVL17 | `scoredAgent` and the bare agent, sharing one `IdGen` sequence and one script, with a scorer that never settles | A run is consumed | The events are deep-equal to the bare agent's, and the stream ends while the scoring is still pending |
| FR-EVL18 | A raw scorer that throws synchronously, a rejecting sink, a throwing `sample`, a throwing `onError` | Runs are consumed | No run fails; no `unhandledRejection` event is observed; `onError` receives each failure except its own; `flush()` resolves |
| FR-EVL19 | `maxPending: 2` and 5 runs whose scorers are blocked | Runs are consumed | 3 are dropped, and `onDrop` is called 3 times |
| FR-EVL20 | `sample` returning false | Runs are consumed | Nothing is scored, and the sink is never called |
| FR-EVL21 | Runs consumed through `result`, through an early `break`, ending in `run.error`, and a run interrupted then resumed | `scoredAgent` | `result` and `run.error` runs are scored. A run aborted by `break` is not. The interrupted run is scored once, when its resume ends. Scorers receive `case = { id: runId }`. |
| FR-EVL22 | `exactMatch`, `includes`, `jsonMatch` (with ignored keys), `regexMatch`, and `embeddingSimilarity` on `hashEmbedder` | Cases are scored | The expected scores hold. A case without `expected.output`, or a zero vector, is not scored. |
| FR-EVL23 | A summary scorer, then a summary scorer named like a scorer | `runGoldenSet`, `formatReport` and `checkThresholds` | Its value appears in `report.summaries`, the Markdown and the threshold check. A shared name throws `LugosConfigError` when the run starts. |
| FR-EVL24 | Each of the capabilities: cases from runs (FR-EVL1), trajectories (FR-EVL6), judges (FR-EVL7), feedback (FR-EVL11), comparison (FR-EVL16), online scoring (FR-EVL17), heuristics (FR-EVL22), trials (FR-EVL13) and summaries (FR-EVL23) | Its first test is written | It fails on 0.9.0. This is recorded in the task notes before the code. |

### Trajectory decision table (FR-EVL6)

Calls are written as `name(args)`. Multiset semantics apply throughout.

| # | order | args | expected | actual | score |
|---|---|---|---|---|---|
| 1 | same | exact | `a(1) b(2)` | `a(1) b(2)` | 1 |
| 2 | same | exact | `a(1) b(2)` | `b(2) a(1)` | 0 |
| 3 | anyOrder | exact | `a(1) b(2)` | `b(2) a(1)` | 1 |
| 4 | anyOrder | exact | `a(1)` | `a(1) a(1)` | 0 |
| 5 | includes | exact | `a(1)` | `c() a(1) d()` | 1 |
| 6 | includes | exact | `a(1) a(1)` | `a(1)` | 0 |
| 7 | onlyExpected | exact | `a(1) b(2)` | `a(1)` | 1 |
| 8 | onlyExpected | exact | `a(1)` | `a(1) c()` | 0 |
| 9 | same | ignore | `a(1)` | `a(9)` | 1 |
| 10 | same | partial | `a({x:1})` | `a({x:1,y:2})` | 1 |
| 11 | same | partial | `a({x:[1]})` | `a({x:[1,2]})` | 0 |
| 12 | includes | partial | `a({x:1}) a({y:2})` | `a({x:1,y:2}) a({x:1})` | 1 (greedy matching would give 0) |
| 13 | same | exact | `a(raw "abc")` | `a("abc")` | 0 |
| 14 | same | exact, with override `a: ignore` | `a(1) b(2)` | `a(9) b(2)` | 1 |
| 15 | same | exact, with override `a: (x, y) => x.id === y.id` | `a({id:1,t:2})` | `a({id:1,t:3})` | 1 |
| 16 | same | partial | `a({o:{x:1}})` | `a({o:{x:1,y:2}})` | 1 |
| 17 | onlyExpected | exact | `a(1)` | `a(1) a(1)` | 0 |
| 18 | same | exact | (empty) | (no call) | 1 (an empty trajectory is scored, unlike a missing one) |

### Non-functional requirements

- **NFR-EVL1.** The core gains zero lines, measured by `report-size`.
- **NFR-EVL2.** evals stays at or under 1,500 lines (1,400 until the maintainer raised it on 2026-12-03, after the second tripwire was passed), with tripwires at 1,095 once T2, T3 and T4 are closed, at 1,260 once T2 to T6 are closed, and at 1,450 once T7 is closed (ADR 0014 §1). otel stays at or under 400.
- **NFR-EVL3.** Every new export has a usage test (`check-usage`), and the suite runs offline (`denyNetwork`).
- **NFR-EVL4.** The README, the guide, the glossary, `docs/standards.md`, `design.md` and the changeset are updated. The changeset records the behaviour change for throwing scorers.

### Tasks

| Task | Does | After |
|---|---|---|
| T1 | Research, this specification, ADR 0014, independent review and delta review, maintainer approval | — |
| T2 | Report shapes and FR-EVL0; cases from runs and trajectories: FR-EVL1 to FR-EVL6 | T1 |
| T3 | Judge scorers: FR-EVL7 to FR-EVL10 (note the `Object.is` rule of ADR 0014 §5) | T2 |
| T4 | Trials, concurrency, errors, heuristics and summaries: FR-EVL13 to FR-EVL15, FR-EVL22, FR-EVL23. Then the first size tripwire, once T2, T3 and T4 are all closed. | T2 |
| T5 | Feedback and the OpenTelemetry event: FR-EVL11, FR-EVL12 | T3 |
| T6 | Comparison: FR-EVL16. Then the second size tripwire. | T4 |
| T7 | Online scoring: FR-EVL17 to FR-EVL21 | T4, T5 |
| T8 | Documentation, usage tests, size and changeset, FR-EVL24 evidence; the milestone in exit | T2 to T7 |
| T9 | The independent judge, then the maintainer's acceptance | T8 |

## M12 — specification

**Status:** done (accepted by the maintainer on 2026-12-03: "oui, accepte M12", after the independent judgment: accept with findings, 89/100, findings fixed with tests). Before that: in exit (2026-12-03: T1 to T10 committed, 33 of 33 criteria covered). Approved on 2026-12-03, by the agent under the delegation: independent review 1 "revise", delta review "approve once two text fixes are made", both made. Proposed the same day, with [ADR 0015](../decisions/0015-prompts-and-model-resilience.md); revised the same day after independent review 1 (verdict "revise": B1, I1 to I4, M1 to M10, all applied; then a delta review: I-a, I-b, M-a to M-e applied). The maintainer fixed the placement and the size targets on 2026-12-03 (decisions, "M12 placement and size targets"): a new package `@lugos/models`, a core that gains only the `Usage` fields with a tripwire at 2,110, tool retries in `@lugos/tools`, and the targets provider-http 1,650, otel 450 and testing 1,480. The agent may approve this specification and ADR 0015 under the delegation, after an independent review with no blocking finding. The research (the seams of the code at `5769429`, the standards and established practice) is private, in `docs/context/local/m12/`. ADR 0015 holds the shapes, mappings and decision rules that the criteria below cite.

### Goals

- **G1.** An application reads its instructions from a prompt source by name and by immutable version or movable label, through a cache that keeps serving when the source is slow or down. The version reaches the trace.
- **G2.** A model port is wrapped, with no core change, to:
  - fall back to another port when a model call fails before its first part;
  - route each model call to a port the caller chooses;
  - replay a cached reply;
  - wait for the caller's rate limiter.
- **G3.** A tool that declares itself idempotent is retried under the same idempotency key; any other tool is never retried.
- **G4.** `Usage` carries the cached-input, cache-write and reasoning token counts that each wire format reports, and traces record them.
- **G5.** A provider failure says whether the context overflowed, a rate limit or a quota was hit, or the service was overloaded.

### Non-goals

- **NG1.** No prompt storage, editing, promotion or templating. Moving a label is the caller's. lugos renders no variables into a prompt, so user input never enters the system role through a prompt, and `gen_ai.prompt.variables` is never set.
- **NG2.** No default model, fallback chain, routing policy, rate, cache store, cache lifetime, retry count or delay. These are the caller's policies.
- **NG3.** No timer started by `@lugos/models`, and no clock or randomness read by it: the caller passes a `Clock` and its limiter. The only ambient call is the SHA-256 digest of the default cache key (`crypto.subtle`).
- **NG4.** No fallback after a part was yielded, and no fallback on a finish reason (a refusal is a `content-filter` finish, not an error). Reporting which port answered is left to the caller's `onFallBack`; no event or stream part is added.
- **NG5.** No new third-party dependency. The property test uses a seeded loop, not a property-testing library.
- **NG6.** AG-UI's `lugos.usage` keeps its two counts.

### Criteria

| ID | Given | When | Then |
|---|---|---|---|
| FR-RES0 | The suite at `5769429` | It runs after M12 | Every test passes unchanged, except the tests of the rows amended below (FR-OR5, FR-MSG6, FR-GD1), the package-count tests and `scripts/test/size.test.ts` that ADR 0015 §11 lists, and the assertions on re-coded provider failures (model calls, `embed` and `transcribe`), each listed in the provider-http changeset (ADR 0015 §6) |
| FR-RES1 | `addUsage` on `{ inputTokens: 10, outputTokens: 5, cachedInputTokens: 4 }` and `{ inputTokens: 6, outputTokens: 2, reasoningTokens: 1 }`; then on two usages with no detail field; then a run whose two model calls report `cachedInputTokens` 4 and none | The sums are taken, and the run ends | The first sum is `{ inputTokens: 16, outputTokens: 7, cachedInputTokens: 4, reasoningTokens: 1 }`. The second has no detail key. `RunResult.usage` and `StepContext.usage` hold `cachedInputTokens: 4`. A detail field never makes a usage `estimated`. |
| FR-RES2 | A `finish` part whose detail counts are `-1`, `1.5` and `"3"`; then a serialized run state from `5769429`, with no detail field, resumed | The model call is charged; the run resumes | Each invalid detail count is absent from the `usage` event, and `inputTokens` and `outputTokens` are charged as before. The resumed run's usage has no detail key. |
| FR-RES3 | A new hand-written Chat Completions cassette whose final chunk reports `prompt_tokens: 20`, `completion_tokens: 9`, `prompt_tokens_details: { cached_tokens: 8, cache_write_tokens: 3 }`, `completion_tokens_details: { reasoning_tokens: 5 }`; the cassette `chat-text-final-usage`; the recorded cassette `live/chat-json-schema-strict` (`completion_tokens_details: null`) | Each stream is read | The first `finish` has `usage` `{ inputTokens: 20, outputTokens: 9, cachedInputTokens: 8, cacheWriteInputTokens: 3, reasoningTokens: 5 }`. The second has only `inputTokens` and `outputTokens`. The third has no `reasoningTokens`. |
| FR-RES4 | The cassette `responses-text` (`input_tokens: 12`, `output_tokens: 4`, `cached_tokens: 3`, `reasoning_tokens: 2`) | It is streamed | The `finish` `usage` is `{ inputTokens: 12, outputTokens: 4, cachedInputTokens: 3, reasoningTokens: 2 }` (FR-OR5, amended as below) |
| FR-RES5 | The cassettes of FR-MSG6; a hand-written Messages cassette whose last `message_delta` carries `output_tokens: 19` and `output_tokens_details: { thinking_tokens: 7 }`, the shape of the recorded session `live-m8/messages/cache/002` | Each stream is read | `usage` is `{ inputTokens: 60, outputTokens: 12, cachedInputTokens: 30, cacheWriteInputTokens: 20 }`, then `inputTokens: 10` with no cache key (FR-MSG6, amended as below). The third has `outputTokens: 19, reasoningTokens: 7`. |
| FR-RES6 | Hand-written cassettes: a Chat Completions 400 with `code: "context_length_exceeded"`; a Messages 400 `invalid_request_error` whose message is `prompt is too long: 210000 tokens > 200000 maximum`; an Open Responses 400 `invalid_request` with no code | Each model call is made | The first two `error` parts carry a `ProviderError` with code `context_overflow`, `retryable: false`, the raw `status` and `providerCode`, and one request each. The third stays `provider_error`. |
| FR-RES7 | Hand-written 429 cassettes: Chat Completions `rate_limit_exceeded`, Messages `rate_limit_error`, Open Responses `too_many_requests`; the cassette `retry-429` | Each model call is made with `maxRetries: 0`, then `retry-429` with `maxRetries: 1` | Each `ProviderError` has code `rate_limited` and `retryable: true`. `retry-429` is retried once and ends in its 200 reply. |
| FR-RES8 | Hand-written 429 cassettes: Chat Completions `insufficient_quota`, Chat Completions `monthly_spend_limit_exceeded`, Messages `rate_limit_error` with `error.details.error_code: "enforced_spend_limit_reached"` | Each model call is made with `maxRetries: 2` | Each `ProviderError` has code `quota_exceeded` and `retryable: false`, after exactly one request |
| FR-RES9 | Hand-written cassettes: a Messages 529 `overloaded_error` then a 200; a Messages 200 whose stream holds `event: error` with `overloaded_error`; a Chat Completions 503 with `code: "server_is_overloaded"` | Each model call is made with `maxRetries: 1`, the last with `maxRetries: 0` | The 529 is retried and the reply is the 200's. The in-stream error part carries code `overloaded`, `retryable: true`, after one request. The 503 gives code `overloaded`. |
| FR-RES10 | A hand-written cassette: a 500 with the header `x-should-retry: false`; the cassette `auth-retry-503` | Each model call is made with `maxRetries: 2` | The 500 gives `provider_error` with `retryable: false`, after one request. `auth-retry-503` is retried as before. |
| FR-RES11 | A 401 cassette (`error-401`); unresolvable credentials; the cassette `messages-stop/refusal`; then an agent on each FR-RES6 to FR-RES9 cassette | Each runs | The 401 stays `provider_error`, credentials stay `credentials_unavailable`, the refusal stays a `content-filter` finish and its run ends with `model_incomplete`. Each agent's `run.error.code` is the new code. |
| FR-RES12 | `modelPortContract`, with each port built around `fakeModel([scenario.reply])` | It runs on `fallbackModel` whose first port fails with a retryable error part, `routedModel`, `cachedModel` with an empty cache, `cachedModel` with a cache pre-filled by a first pass, and `rateLimited` | Every case passes for each of the five |
| FR-RES13 | The fallback decision table that follows these criteria (each row one test) | `fallbackModel` streams | Each row's outcome holds, and each row asserts how many times each port was called |
| FR-RES14 | `fallbackModel` with an empty list; two ports `a:x` and `b:y`; an `onFallBack`; two concurrent streams through one `fallbackModel`, whose first port fails only on its first model call | It is built, then streams | The empty list throws `LugosConfigError`. `id` is `a:x`, and an agent's `run.started.model` is `a:x`. `onFallBack` receives the error and the failing port once per switch. The two streams decide apart: one falls back and one does not. |
| FR-RES15 | `routedModel(choose, { id: 'router:default' })`, a `choose` that picks by `request.tools.length`, then one that throws | Two model calls stream | `choose` receives each request, signal included, and the chosen port's parts are yielded unchanged. `id` is `router:default`. A throwing `choose` rejects the stream with its error, and no port is called. |
| FR-RES16 | `cachedModel` over a counting port and a memory cache; two identical requests; then an agent run whose model call is a hit | Both stream, then the run ends | The port is called once. `set` is called once, with parts deep-equal to the port's. The second stream's parts are deep-equal to the first's, except the `finish` `usage`, which is `{ inputTokens: 0, outputTokens: 0 }`. The run's `usage` event is zero and not `estimated`. |
| FR-RES17 | Replies ending with finish `length`, `content-filter`, `other`, an `error` part, a throw, an abort mid-stream, no finish, finish `error`, finish `interrupted`, and a `stop` reply holding a `provider-data` part whose `data` is not JSON (a `Date`); then requests that differ only in `temperature`, in one message, or in one tool; then the default key and a caller `key` | Each streams through `cachedModel` | `set` is never called for the first ten. The three requests give three keys. The default key equals the SHA-256 hex digest, computed in the test with `node:crypto`, of `JSON.stringify([port.id, request without signal])`. A caller key is used verbatim. |
| FR-RES18 | A cache hit with a signal aborted before the model call; a cache whose `get` rejects; one whose `set` rejects; one whose `set` never settles; stored entries with no `finish`, with two `finish` parts, with a `finish` `length`, with a `provider-data` part whose `data` is not JSON, and one that is not an array | Each streams, with an `onError` | The aborted one rejects with `signal.reason` and yields no part. A rejecting `get` is a miss: the port streams and `onError` receives the error. A rejecting `set` still delivers every part, and `onError` receives the error. With a `set` that never settles, every part, `finish` included, is still yielded and the stream ends (`set` is not awaited). Each invalid entry is a miss: the port streams, and `onError` receives one error naming the key. |
| FR-RES32 | An agent with `budget: { maxOutputTokens: 100 }` over `cachedModel` and a counting port that answers by request: a tool call reporting `outputTokens: 10` when the last message is the user's, and the answer when a tool result is present; then the same with a caller `key` that omits `maxOutputTokens` | The run is made twice with each key | With the default key, the port is called 3 times: the second run's first step is a hit with zero usage, so its second request carries `maxOutputTokens: 100` instead of 90 and misses. With the caller key, the port is called 2 times: both steps of the second run hit. |
| FR-RES19 | `rateLimited` over a counting port, with a limiter that records the order of calls and returns a `release` | Model calls end with a `finish`, an `error` part, a throw, an abort and an early `break`; then an inner port that never settles, whose signal is aborted, consumed by an agent run; then an `acquire` that rejects with `signal.reason` | `acquire(request, signal)` settles before the port is called. `release` is called exactly once in each of the five endings. With the port that never settles, `release` is called exactly once on the signal's `abort` event, before the inner port settles, and the run ends `aborted`. `record` receives the `finish` usage before the `finish` part is yielded. A rejecting `acquire` rejects the stream with `signal.reason`, and the port is never called. |
| FR-RES20 | 200 tools generated with `seededRandom(1212)`: `idempotent` absent or `false`, any effect, outcomes drawn from a throw, `toolError('tool_failed')`, `toolError('tool_timeout')` and a value, and any policy with `maxRetries` in 0 to 5 | `retrying(tool, policy)`, then one tool call through an agent | `retrying` returns the tool itself (`Object.is`), and `execute` runs exactly once per tool call (property test) |
| FR-RES21 | An idempotent tool that returns `tool_failed`, throws, then returns a value; `maxRetries: 3`; a recording `delayMs` and `sleep`; then the FR-RES20 cases with `idempotent: true` | One tool call runs | The result is the value. `execute` ran 3 times, and the three `ctx` values have equal `idempotencyKey` and `callId`. `delayMs` received 1 then 2, and `sleep` received their values and `ctx.signal`. Over the generated cases, `execute` runs at most `1 + maxRetries` times, always with equal `idempotencyKey` and `callId`, and the last outcome is the one returned or thrown. |
| FR-RES22 | An idempotent tool returning `input_invalid`, `output_invalid`, `denied`, a `toolElicitation` and a value; a failure after which `ctx.signal` is aborted; a `sleep` that rejects with `signal.reason`; `maxRetries` of `-1`, `1.5` and `NaN` | Each runs, or `retrying` is called | The first five are returned after one execution. The aborted one returns or throws its last outcome with no further attempt. The rejected sleep propagates `signal.reason`. The three policies throw `LugosConfigError`. |
| FR-RES23 | `promptSourceContract` (`@lugos/testing`, typed structurally so that testing still imports only the core) | It runs on `memoryPromptSource`, on `memoryPromptSource` assigned to `@lugos/models`'s `PromptSource` in a type test (`expectTypeOf`) in `packages/models/test/`, where the graph allows `@lugos/testing`, then on three planted adapters: one that falls back to the newest version for an unknown label, one that trims the text, one that resolves an unknown name | Every case passes on `memoryPromptSource`, and each planted adapter fails at least one case. The cases are listed in ADR 0015 §8. |
| FR-RES24 | `cachedPromptSource` over a counting source and a `fixedClock`, `maxAgeMs: 60000` | A version is fetched twice, the second time after the clock moved by 10⁹ ms | The source is called once, and both results are deep-equal |
| FR-RES25 | The same, with a label moved by the counting source from version `1` to `2` after the first fetch | The label is fetched at t = 0, t = 59,999, t = 60,000 and after the revalidation settles; then 5 concurrent fetches of a new label | Versions `1`, `1` (no call), `1` (stale, one revalidation started) and `2`. The concurrent fetches make one source call. A stale fetch during a revalidation starts no second one. |
| FR-RES26 | A source that rejects with an `Error`, then with a `LugosError` coded `prompt_not_found`; a revalidation that rejects; a `fallback`; a reference with both `version` and `label`; `maxAgeMs: -1` | Each is fetched or built | A miss rejects and the next fetch calls the source again. A failed revalidation keeps the stale entry and calls `onError` once. On a miss whose source fails with an `Error`, the fallback's prompt is returned unmodified, with its own version, and is not cached; a `prompt_not_found` rejection is never replaced. A reference with both rejects, and `maxAgeMs: -1` throws, each with `LugosConfigError`. The source never receives a caller's signal. Two concurrent fetches of one label on a miss, the first's signal aborted: the first rejects with its `signal.reason`, the second resolves, the source is called once, and its result is cached. An aborted fetch on a miss with a `fallback` rejects with `signal.reason` and the fallback is not called. An aborted fetch on a warm cache rejects with `signal.reason`. `cachedPromptSource(memoryPromptSource(…))` passes `promptSourceContract`. |
| FR-RES27 | `tracedAgent` with `prompt: { name: 'triage', version: '7' }`, then without it, on a run with two model calls and a tool call | The run is traced | Each `chat` span carries `gen_ai.prompt.name` `triage` and `gen_ai.prompt.version` `7`; the agent and tool spans carry neither. Without the option, no span does. The conventions fixture marks rows 82 and 83 of `client-inference.md` `set`, and the conventions test passes. |
| FR-RES28 | A run whose first model call reports `cachedInputTokens: 30, cacheWriteInputTokens: 0, reasoningTokens: 7` and whose second reports none | It is traced | The first `chat` span carries `gen_ai.usage.cache_read.input_tokens` 30 and `gen_ai.usage.reasoning.output_tokens` 7, and no `gen_ai.usage.cache_write.input_tokens` (zero). The second carries none of the three. `gen_ai.usage.input_tokens` and `output_tokens` are unchanged, and the agent span carries only those two. The names come from a constant copied with their lines (`client-inference.md:106`, `:107`, `:113` at `v0.1.0`). |
| FR-RES29 | `dependency-graph.json` with `@lugos/models` (`lugos: ["@lugos/core"]`, test `@lugos/testing`, `ambient: ["runtime/hash.ts"]`); a planted import of `@lugos/provider-http` in its `src/`; a planted `Date.now()` in another runtime file | `check-deps` runs | The graph passes; each planted violation fails with its rule. The package's first commit comes after ADR 0015's approval. |
| FR-RES30 | Every new export of core, models, tools, testing, provider-http and otel; `docs/guides/` | `check-usage` and the guides test run | Every export is used by a usage test or excluded with a reason. `docs/guides/models.md` has the five sections and is linked from the models README; there are 14 guides (FR-GD1, amended as below). |
| FR-RES31 | Each capability: usage details (FR-RES1), wire usage (FR-RES3 to FR-RES5), error codes (FR-RES6 to FR-RES10), fallback (FR-RES13), routing (FR-RES15), response cache (FR-RES16, FR-RES32), rate limiting (FR-RES19), tool retries (FR-RES21), prompt contract (FR-RES23), prompt cache (FR-RES25) and the trace attributes (FR-RES27, FR-RES28) | Its first test is written | It fails at `5769429`. This is recorded in the task notes before the code. |

### Fallback decision table (FR-RES13)

Ports `a` and `b`. "Retryable" means an error object with `retryable: true`, as a `ProviderError` coded `rate_limited`, `overloaded` or a retryable `provider_error` carries; "permanent" means `retryable: false`. Calls counts `a`, then `b`.

| # | `a` does | Predicate | Outcome | Calls |
|---|---|---|---|---|
| 1 | throws a retryable error before any part | default | `b`'s parts, deep-equal to `b` alone | 1, 1 |
| 2 | yields a retryable `error` part first | default | `b`'s parts; `a`'s error part is not yielded | 1, 1 |
| 3 | yields a permanent `error` part first (a 401) | default | `a`'s error part, then nothing | 1, 0 |
| 4 | throws a plain `Error` with no `retryable` | default | rejects with that error | 1, 0 |
| 5 | yields a `text-delta`, then a retryable `error` part | default | both parts, as `a` yielded them | 1, 0 |
| 6 | yields `provider-data`, then a retryable `error` part | default | both parts, as `a` yielded them | 1, 0 |
| 7 | its signal is aborted while `a` waits | default | rejects with `signal.reason`, unwrapped | 1, 0 |
| 8 | throws `signal.reason` after an abort, the reason having `retryable: true` | default | rejects with `signal.reason` | 1, 0 |
| 9 | yields a retryable `error` part first; `b` also | default | `b`'s error part, in `b`'s form | 1, 1 |
| 10 | yields a retryable `error` part first; `b` throws a retryable error | default | rejects with `b`'s error | 1, 1 |
| 11 | yields a permanent `error` part first | `() => true` | `b`'s parts | 1, 1 |
| 12 | yields a retryable `error` part first | `() => false` | `a`'s error part | 1, 0 |
| 13 | yields `finish` `content-filter` with no other part | `() => true` | `a`'s finish: a finish is never a reason to fall back | 1, 0 |
| 14 | yields a retryable `error` part first, and the signal is aborted before `b` is called (inside `onFallBack`) | default | rejects with `signal.reason`, unwrapped | 1, 0 |
| 15 | completes with zero parts | default | no part: the empty stream passes through unchanged, and the core reports the missing finish | 1, 0 |

### Amended rows of earlier milestones

These amendments are design decisions of M12 (ADR 0015 §4 and §11). The task that makes them edits the rows in place, marked "amended during M12 T…, decisions hh:mm".

- **FR-OR5** (M7). Then clause today: "… one `finish { unified: 'stop', raw: 'completed' }` with `usage` exactly `{ inputTokens, outputTokens }` from the terminal response …". Amended: "… with `usage` exactly `{ inputTokens, outputTokens, cachedInputTokens, reasoningTokens }` from the terminal response …".
- **FR-MSG6** (M8). Then clause today: "`usage` is `{ inputTokens: 60, outputTokens: 12 }`, then `inputTokens: 10`". Amended: "`usage` is `{ inputTokens: 60, outputTokens: 12, cachedInputTokens: 30, cacheWriteInputTokens: 20 }`, then `inputTokens: 10` with no cache key".
- **FR-GD1** (M9). "It holds one guide per package (13 files)" becomes "(14 files)", and D-2's "the 13 guides" becomes "the 14 guides".

### Non-functional requirements

- **NFR-RES1.** The core gains only the `Usage` detail fields, about 12 lines, measured by `report-size` once T2 is closed (ADR 0015 §2). Work stops and reports if the core passes **2,110** lines.
- **NFR-RES2.** Size targets and tripwires (ADR 0015 §1), each a stop-and-report:
  - `@lugos/models` ≤ 400, with the prompt source port types, tripwire **360** once T5, T6 and T8 are closed;
  - provider-http ≤ 1,650, tripwire **1,640** once T3 and T4 are closed;
  - testing ≤ 1,480, tripwire **1,470** once T8 is closed;
  - otel ≤ 450, tripwire **445** once T9 is closed;
  - tools stays ≤ 500.
- **NFR-RES3.** No new third-party dependency. Every new export has a usage test, and the suite runs offline (`denyNetwork`).
- **NFR-RES4.** The READMEs of core, models, tools, testing, provider-http and otel, the new guide, the glossary, `docs/standards.md`, `design.md` and the changesets are updated. The provider-http changeset records the re-coded failures as a behaviour change (ADR 0015 §6).

### Tasks

| Task | Does | After |
|---|---|---|
| T1 | Research, this specification, ADR 0015, independent review and delta review, approval under the delegation | — |
| T2 | Core: the `Usage` detail fields only: FR-RES1, FR-RES2. Then the core tripwire, measured on these lines alone. | T1 |
| T3 | provider-http usage on the three wire formats: FR-RES3 to FR-RES5, with FR-OR5 and FR-MSG6 amended | T2 |
| T4 | provider-http error codes: FR-RES6 to FR-RES11. Then the provider-http tripwire, once T3 and T4 are closed. | T1 |
| T5 | `@lugos/models`: graph entry, size target, package files; `fallbackModel` and `routedModel`: FR-RES13 to FR-RES15, FR-RES29, and their FR-RES12 cases. It may run beside T2 to T4: its tests use error objects with `retryable`, not provider-http. | T1 |
| T6 | `cachedModel` and `rateLimited`: FR-RES16 to FR-RES19, FR-RES32, and their FR-RES12 cases | T5 |
| T7 | `retrying` in `@lugos/tools`: FR-RES20 to FR-RES22 | T1 |
| T8 | Prompts: the port types and `cachedPromptSource` in models, `promptSourceContract` and `memoryPromptSource` (structural types) in testing: FR-RES23 to FR-RES26. Then the models and testing tripwires. | T5 |
| T9 | otel: the prompt and usage-detail attributes: FR-RES27, FR-RES28. Then the otel tripwire. | T2 |
| T10 | Documentation, usage tests, guide, the package counts from 13 to 14 (ADR 0015 §11), sizes, changesets, FR-RES0, FR-RES30 and FR-RES31 evidence; the milestone in exit | T2 to T9 |
| T11 | The independent judge, then the maintainer's acceptance | T10 |

## M13 — specification

**Status:** done (accepted by the maintainer on 2026-12-03: "1 accepté", after the independent judgment: accept with findings, 88/100, findings fixed with tests in `2d6bb5b`). Before that: in exit (2026-12-03: T1 to T11 committed, 33 of 33 criteria covered; the independent judgment (T12) and the maintainer's acceptance remain). Approved on 2026-12-03, by the agent under the delegation (independent review 1 "revise", all findings applied; delta review "approve with changes", D1 to D6 applied). Proposed the same day, with [ADR 0016](../decisions/0016-request-hook-and-context-control.md); revised the same day after independent review 1 (verdict "revise": B1, B2, I1 to I7, M1 to M14, all applied). The re-derived core estimate (about 134 lines after the factor of ADR 0009) passed the 85-line cap; the maintainer cut options B to F of ADR 0016 §1 and set the cap to 115 lines with a tripwire at 108 (decisions, 3 Dec, "M13 core cap revised: 115 lines, tripwire 108"); the estimate is now about 92, or 94 to 97 by the delta review's count (ADR 0016 §1). The agent may approve it under the delegation after an independent review with no blocking finding. The maintainer fixed the core cost, the placement and the cache hints on 2026-12-03 (decisions, "M13 core cost, placement and cache hints"): a core cap of 85 lines with a tripwire at 80 (since revised), a new package `@lugos/context` (target 350), `todoTool` and `agentTool` in `@lugos/tools` (target 500), a `redact` option in `@lugos/otel` within its 450 target, cache hints as documented `body` fields with per-message breakpoints deferred. The agent decided that a tool hidden at a step is refused with `tool_not_offered` (decisions, 3 Dec). The research (the seams of the code at `5fedb32`, the standards and established practice) is private, in `docs/context/local/m13/`. ADR 0016 holds the shapes and rules that the criteria below cite.

### Goals

- **G1.** A middleware rewrites the messages and the tools of a model request before it is sent, through a `prepareModel` hook, while `transition()` stays pure and the core checks what is sent: system messages unchanged, tools a subset of the agent's, the budget on the request actually sent.
- **G2.** The rewritten request is a view: the transcript, the run state, the stores and the events keep the original.
- **G3.** A tool hidden at a step never runs.
- **G4.** A tool reports the usage it spent, and the run's budget, result and traces count it. Usage spent inside a hook (a summarizer's) is handed to the caller, not charged by the core.
- **G5.** `@lugos/context` offers compaction with a caller summarizer, per-step tool selection with a caller selector, and request redaction with a caller function; the same function redacts trace content in `@lugos/otel`.
- **G6.** `@lugos/tools` offers an opt-in todo tool and a subagent tool whose usage adds to its parent's budget and whose interrupts surface in the parent run.
- **G7.** Provider cache hints are documented and tested as `body` fields.

### Non-goals

- **NG1.** No detector, pattern, threshold, tokenizer, summary prompt, selection policy, depth limit or child budget: each is the caller's. lugos reads no environment variable for trace content.
- **NG2.** The hook changes neither `toolChoice`, the format, the sampling fields, `maxOutputTokens` nor the model. It never edits a tool spec.
- **NG3.** No persisted compaction; no server-side compaction that returns a block to send back.
- **NG4.** No redaction of stores, of the event stream or of streamed output toward a client (M14 holds encrypting store wrappers).
- **NG5.** No nested child events in the parent's stream, and no child durability of its own: a parent recovery runs the child again under the same derived ids.
- **NG6.** No per-message cache breakpoint, no `allowed_tools` tool choice, no `gen_ai.conversation.compacted` attribute, no `redact` on evaluation events: follow-ups.
- **NG7.** No new third-party dependency. Property tests use a seeded loop.

### Sizes

Non-test lines (`bun run size`). Passing a tripwire stops the work for a decision (ADR 0009). The core cap and tripwire are the maintainer's (decisions, 3 Dec); the other new tripwires follow his M12 precedent, 90 % of each increase (ADR 0015 §1).

| Package | At `5fedb32` | Target | M13 estimate | Tripwire |
|---|---|---|---|---|
| core | 2,103 | 2,300; M13 cap **+115** (2,218) | +92 (66 raw × 1.4) | **+108** (2,211), from T2 to T4 |
| context | — (new) | **350** | 250 | **315**, once T5 and T6 are closed |
| tools | 232 | 600 (500 until the ADR 0016 amendment of 2026-12-03) | +165 (+265 measured) | **570** (473 until the amendment, passed at 497) |
| otel | 405 | 450 | +12 | **445**, once T7 is closed |
| testing | 1,448 | 1,480 | 0 | 1,470 |
| provider-http | 1,605 | 1,650 | 0 (tests only) | 1,640 |

### Criteria

| ID | Given | When | Then | Task |
|---|---|---|---|---|
| FR-CTX0 | The suite at `5fedb32` | It runs after M13 | Every test passes unchanged, except FR-GD1 (amended below), the package-count and entry-point-count tests and `scripts/test/size.test.ts` that ADR 0016 §13 lists, and tests added after the existing ones in a file; `scripts/test/m13-evidence.test.ts` checks this against a fixture of the suite's hashes at `5fedb32` | T11 |
| FR-CTX1 | An agent with two middlewares implementing `prepareModel`, the first appending a user message `A`, the second recording what it receives; a `beforeModel` hook that returns `guide` once | A run of two steps is made | The second hook receives the first's output; the model receives the second's output. Each hook's context holds `runId`, `step` (the step about to start), `messages`, `usage`, `context` and the run's `signal`. The `guide` feedback is in the messages the first hook receives. `step.started` follows the pipeline. | T2 |
| FR-CTX2 | A `prepareModel` that appends a user message holding a marker; a durable run interrupted by an approval, then resumed | The run ends, is serialized and resumed | No event, no save-point record, no conversation-store write and no `RunResult.state` holds the marker; `state.messages` deep-equals a run without the hook. After the resume, the hook runs again before the next model call. No `decision` event names `prepareModel`. | T2 |
| FR-CTX3 | An agent whose middleware implements only the four decision hooks | A run is made | No `prepare-model` command is issued, and every request deep-equals the request of the same run at `5fedb32` | T2 |
| FR-CTX4 | 200 runs generated with `seededRandom(1313)`: user input, tool results and conversation history carrying unique markers; a `prepareModel` composed of allowed operations (identity, dropping or reordering non-system messages, inserting a user message, hiding tools) and forbidden ones (adding a system message, appending a marker to the system text, turning a message into `system`, moving the system message to another index, removing it) | Each runs on a scripted model | Every request the model receives has exactly the planned system messages at their indexes and no marker in a system message. Every case with a forbidden operation ends with `run.error` coded `request_invalid` before its model call, with no `step.started` and no model call charged (property test). | T2 |
| FR-CTX5 | A `prepareModel` that, in turn: adds a tool spec the agent lacks; returns an agent tool with an edited description; then one that drops the `endOn` tool | A run is made for each | The first two end with `run.error` coded `request_invalid` naming the failed check, before `step.started`, the model never called and no model call charged. The third is not refused by the core: the model receives a request without the end tool (left to the provider, ADR 0016 §3). A hook that hides and reorders the agent's tools passes. | T2 |
| FR-CTX6 | `budget: { maxInputTokens }` smaller than the untransformed request's worst case and larger than the prepared one; then a hook that grows the request past it; then `budget: { maxOutputTokens: 100 }` with a hook that shrinks the request; then a run whose output tokens are exhausted, and one whose input tokens used reach `maxInputTokens`, each with a counting hook | A run is made for each | The first run's model call is made, with the worst case computed on the prepared request. The second ends with stop reason `budget`, before `step.started`. In the third, `request.maxOutputTokens` is the allowance computed on the prepared request. In the last two, the run ends with `budget` before the pipeline: the counting hook is never called. | T2 |
| FR-CTX7 | A `prepareModel` that throws a `LugosError` coded `x`; then one that waits while the run is aborted | A run is made for each | The first ends with `run.error` code `x` and no `step.started`. The second ends `aborted`; the hook's `ctx.signal` is aborted; no model call is charged. | T2 |
| FR-CTX8 | Tools `a` and `b`; a hook that offers only `a`; a model that calls `b`, then `b` again at the next step, then answers; the same with a durable run killed after its first `reply` save point and recovered; the same with no hook and a call to an absent tool `c` | Each runs | Both calls to `b` get an error result coded `tool_not_offered`, `b`'s `execute` never runs, and the run goes on to `end`. After the recovery, the first step's call to `b` is accepted (offered names are not saved, ADR 0016 §5: selection is not an authorization boundary across a recovery) and the next step's call is refused; with a `beforeTool` hook that denies `b`, `b` never runs, recovery included: the recovered step's call gets the hook's `denied`, the next step's `tool_not_offered` (amended during M13 T3, decisions 3 Dec, "M13 T3"). Without a hook, `c` still gets `unknown_tool`. | T3 |
| FR-CTX9 | A tool that calls `ctx.reportUsage` twice (`{ inputTokens: 10, outputTokens: 5 }`, then `{ inputTokens: 1, outputTokens: 1, cachedInputTokens: 2 }`) then returns a value; one that reports then throws; one that reports then returns a `toolElicitation`; one that reports after its outcome settled; one that reports counts `-1` and `1.5`; a `needsApproval` predicate that reports | Each runs in an agent, one tool call per reply | Each settled call gives one `usage` event holding the sum (`{ inputTokens: 11, outputTokens: 6, cachedInputTokens: 2 }` for the first), emitted when it settles: before its `tool.result`, and for the ask before the `interrupt` event, the interrupted state's usage including it. The throwing tool's usage is charged too; the late report and the predicate's report are ignored; invalid counts are dropped and the usage is `estimated`, as a model call's would be. `RunResult.usage` and the next `StepContext.usage` include it. | T4 |
| FR-CTX10 | `budget: { maxOutputTokens: 100 }`; a tool that reports `outputTokens: 60`; then one that reports `outputTokens: 200` | The run's next step is planned | The next request's `maxOutputTokens` is 100 minus the model's and the tool's output tokens; with 200 the run ends with stop reason `budget` before the next model call | T4 |
| FR-CTX11 | A run whose tool reports usage, traced by `tracedAgent` and mapped by `@lugos/ag-ui` | It runs | The agent span's `gen_ai.usage.input_tokens` and `output_tokens` include the tool's usage, and no `chat` span does; AG-UI emits `lugos.usage` for it | T4 |
| FR-CTX12 | `compaction` with a `trigger` that returns false for 4 steps, then true; `keepSteps: 2`, `chunkSteps: 3`; a counting `summarize`; `memo: new Map()`; assistant messages carrying provider data; then two compaction middlewares with different `namespace`s sharing one memo | A run of 10 steps is made, then a second run with the same memo and transcript | While the trigger is false, the requests are unchanged. Once true, with `S` units in the planned messages, the head holds `floor((S − 2) / 3) × 3` units and the messages before the first unit, and the request is `[system, user(summary text), …tail]` with the summary exactly the summarizer's and no provider data in the tail; with that number at 0 the request is unchanged. The summarizer receives the head (no system message), and is called again only when the head grows (every 3 steps); between moves the request prefix is identical. The second run calls no summarizer. The two namespaces get their own summaries. | T6 |
| FR-CTX13 | 200 transcripts generated with `seededRandom(1314)`: steps with zero to four tool calls, provider data on assistant messages, guide feedback, conversation history; random `keepSteps` and `chunkSteps` | `compaction` prepares each with a trigger that is always true | In every prepared request, each tool call's id has its tool result after it and each tool result follows its call; the summary is in a user message right after the system message; no message after it holds provider data; the last assistant message deep-equals the transcript's without its provider-data parts (property test) | T6 |
| FR-CTX14 | A `summarize` that returns `usage: { inputTokens: 50, outputTokens: 10 }`, with an `onUsage`; the same without `onUsage`; a memo hit; a `summarize` that throws; `keepSteps` 0, `chunkSteps` 1.5 and a missing `memo` | Each runs or is built | `onUsage` receives the usage once, with the hook context of that step; no `usage` event carries it and `RunResult.usage` excludes it; without `onUsage` the run is unchanged; a memo hit calls neither `summarize` nor `onUsage`. The throw ends the run with its error. The invalid options throw `LugosConfigError`. | T6 |
| FR-CTX15 | `toolSelection` with a `select` returning `['c', 'x']` for tools `a`, `b`, `c`, `d` (in that order), `always: ['a']`, `endOn: 'b'`; a model that calls `d`, then answers through `b` | A run is made | The request's tools are `a`, `b`, `c`, in the agent's order (`x` ignored, `d` hidden); the call to `d` is refused with `tool_not_offered` and `d` never runs; `select` receives the hook context and the planned tools | T5 |
| FR-CTX16 | `redaction(redact)` with a `redact` that replaces a marker and records `where`; a transcript holding the marker in the system message, user text, assistant text, a tool call's input (as a string leaf and as an object key), a tool result's output, provider data and a tool description | The request is prepared | The model receives the marker replaced in user text (`'user'`), assistant text (`'assistant'`), the tool call's string leaf (`'tool.arguments'`, the input still valid JSON) and the tool result (`'tool.result'`); the system message, the object key, provider data and the tool spec are unchanged. `state.messages` still holds the marker. `redactMessages` gives the same messages. | T5 |
| FR-CTX17 | `tracedAgent` with `content: 'span'` and `redact`; then `content: 'none'` and `redact`; then `content: 'span'` with no `redact` | A run with an input, a tool call, a tool result and an output, each holding a marker, is traced | With `redact`, the four content attributes hold the marker replaced, and `redact` received `'user'`, `'tool.arguments'`, `'tool.result'` and `'assistant'`. With `content: 'none'`, `redact` is never called and no content attribute is set. With no `redact`, the attributes are as at `5fedb32`. | T7 |
| FR-CTX18 | One caller function, passed to `redaction` and to `tracedAgent`'s `redact`, that replaces a secret and ignores `where` | A traced run with content `'span'` whose input, tool arguments, tool result and string output hold the secret | Neither any request the model receives nor any span attribute holds the secret; the redacted input, tool arguments and tool result strings are equal in both, and the output attribute holds the redacted output; a type test assigns the one function to both option types | T7 |
| FR-CTX19 | `todoTool()` in an agent, with its middleware | The model calls it with a list of three items, then with a list of two, then twice in one reply, then with a status `done` | The first two results are exactly the lists sent (the second replaces the first). Both parallel calls are denied, neither runs, and the run goes on. The invalid status gives `input_invalid`. The tool's effect is `read` and it is idempotent; no system message changes during the run. | T8 |
| FR-CTX20 | `agentTool` with `onEvent`, over a child that ends with output `"done"`; children that stop with `max_steps`, `budget` and a `run.error` coded `x`; a parent aborted while its child waits | Each parent runs | The parent's tool result is `"done"`; each stop gives a `tool_failed` result naming the reason or the code; on the abort, `onEvent` receives the child's `run.finished` with `aborted` and the parent ends `aborted` | T9 |
| FR-CTX21 | A parent with `budget: { maxOutputTokens: 100 }` and an `agentTool` whose child's model reports `outputTokens: 70` | The parent runs | A `usage` event, emitted when the agent tool's call settles and before its `tool.result`, carries the child's usage; `RunResult.usage` includes it; the parent's next request has `maxOutputTokens` reduced by it, or the run stops with `budget` when nothing is left | T9 |
| FR-CTX22 | A child with two tools needing approval, called in one reply; a child whose tool returns a `toolElicitation`; a child whose `beforeModel` hook interrupts; a child with an elicitation and an approval pending together; a durable parent | Each parent runs, ends `interrupted`, is serialized, then resumed: the approvals ask approved with one field `true` and one `false`; the elicitation ask approved with content; the hook's ask approved; the same asks declined | The approvals ask's form has one boolean field per child request, described by reason, tool name and effect; the hook's request is described by its reason; the elicitation's own schema is forwarded; the mixed child gives `tool_failed` naming the limit. Each `carry` holds the child state and reaches no AG-UI client. Approved, the child resumes: the `true` call runs, the `false` call is denied, the elicitation tool receives the content, and the parent ends `end` with the child's output. Declined, the parent's call gets the denied result, no child tool runs, and the child is not resumed. The child's usage of each segment is charged once. | T9 |
| FR-CTX23 | A durable parent killed after its agent tool's journal entry began; a `child` factory that uses its `ids`; the agent tool with `effect: 'external'`, then with `effect: 'read'` | The run is recovered: for `external`, the unknown-outcome request is approved and the run resumed; for `read`, the call runs again at once | The child's run id and its tools' idempotency keys are equal across the two executions, and derive from the parent call's `idempotencyKey` | T9 |
| FR-CTX24 | `agentTool` with `onEvent`; and a `context` mapping that adds a depth counter | The parent runs | `onEvent` receives every child event in order; the parent's stream holds none of them; the child's tools receive the mapped context | T9 |
| FR-CTX25 | Usage tests in `@lugos/provider-http`: the recorded session `live-m8/messages/cache` replayed with `body: { cache_control: { type: 'ephemeral' } }`; hand-written chat and Open Responses cassettes with `body: { prompt_cache_key }` | Each model call is made | The Messages request body holds the top-level `cache_control`, and the `finish` usage has `cachedInputTokens`; the chat and Open Responses bodies hold `prompt_cache_key`; no provider-http source line changed | T10 |
| FR-CTX26 | `dependency-graph.json` with the `@lugos/context` entry of ADR 0016 §1; a planted import of `@lugos/tools` in its `src/`; a planted `Date.now()` in another runtime file | `check-deps` runs | The graph passes; each planted violation fails with its rule. The package's first commit comes after ADR 0016's approval. | T5 |
| FR-CTX27 | Every new export of core, context, tools and otel; `docs/guides/`; the glossary | `check-usage`, the guides test and a glossary check run | Every export is used by a usage test or excluded with a reason. `docs/guides/context.md` has the five sections and is linked from the context README; there are 15 guides (FR-GD1, amended as below). The glossary has the rows ADR 0016's consequences list, `request_invalid` and `tool_not_offered` included. | T11 |
| FR-CTX28 | Each capability: the hook (FR-CTX1), the system check (FR-CTX4), the request checks (FR-CTX5), `tool_not_offered` (FR-CTX8), usage reports (FR-CTX9, FR-CTX30), recovery's worst case (FR-CTX29), compaction (FR-CTX12, FR-CTX32), selection (FR-CTX15), redaction (FR-CTX16, FR-CTX17), the todo tool (FR-CTX19), the agent tool (FR-CTX21, FR-CTX22) and cache hints (FR-CTX25) | Its first test is written | It fails at `5fedb32` (for FR-CTX25, the usage test is new and passes: it documents existing behaviour, and the record says so). This is recorded in `docs/context/usage/m13-red-evidence.md` before the code, and `scripts/test/m13-evidence.test.ts` checks that each named test exists and carries its criterion. | T2 to T11 |
| FR-CTX29 | A durable run with `budget: { maxInputTokens }` that the untransformed request passes and a compacting hook brings back inside, killed after its `model` save point; then the same without a preparing middleware | Each is recovered | The first recovery charges a non-zero `estimated` usage: the input bound of the untransformed request and the remaining output allowance, computed without the fit test, and the run then stops with `budget`; the second charges as at `5fedb32`. A run state saved at `5fedb32` resumes unchanged. | T2 |
| FR-CTX30 | A durable run whose `write` tool reports `{ inputTokens: 5, outputTokens: 3 }`, killed after its `settle` save point; then killed after the next save point | Each is recovered | The tool is not executed again, and its usage is charged exactly once: across the `usage` events of the two executions, the tool's usage appears exactly once; the remaining charges are the model calls' (the lost one's `estimated` worst case included) | T4 |
| FR-CTX31 | `transition()` given one state and one `prepared` input twice; then a state whose agent has a preparing middleware at the step's start | It is called | The two results are deep-equal; the second issues one `prepare-model` command and no other command or event; `check-deps` keeps the core's `domain` layer pure | T2 |
| FR-CTX32 | In `examples/`, a Messages-format transcript of five tool steps whose assistant messages carry thinking blocks, compacted with `keepSteps: 2`; the Messages model over a cassette written by the test's own fixture code, or by a generator script, never edited by hand | The model call is made | The request body's first message is the user summary; no `thinking` block follows it; each `tool_use` is immediately followed by its `tool_result`; the cassette's reply is read. This checks the adapter's mapping offline, not the provider's acceptance, which rests on its documentation (ADR 0016 §13) | T6 |

### Roadmap exit criteria, traced

| Exit criterion | Criteria |
|---|---|
| An ADR sets the core cost and keeps `transition()` pure | ADR 0016 §1 and §2; FR-CTX1, FR-CTX3, FR-CTX31; NFR-CTX1 |
| Untrusted content never reaches the system role through the hook (property test) | FR-CTX4, FR-CTX5, FR-CTX12, FR-CTX13 |
| Redaction applies to spans and requests alike | FR-CTX16, FR-CTX17, FR-CTX18 |
| A subagent's usage adds to its parent's budget | FR-CTX9, FR-CTX10, FR-CTX21, FR-CTX30 |
| Its interrupts surface in the parent run | FR-CTX22 |
| Cache hints as documented `body` fields | FR-CTX25 |

### Amended rows of earlier milestones

- **FR-GD1** (M9). "(14 files)" becomes "(15 files)", and D-2's "the 14 guides" becomes "the 15 guides". The task that makes it edits the rows in place, marked "amended during M13 T11, decisions hh:mm".

### Non-functional requirements

- **NFR-CTX1.** The core grows by at most 115 lines (2,218); work stops and reports if it passes **2,211** at any point from T2 to T4 (ADR 0016 §1; the maintainer's cap after cutting options B to F, estimate about 92).
- **NFR-CTX2.** The other targets and tripwires of the sizes table, each a stop-and-report.
- **NFR-CTX3.** No new third-party dependency. Every new export has a usage test, and the suite runs offline (`denyNetwork`).
- **NFR-CTX4.** The READMEs of core, context, tools, otel and provider-http, the new guide, the glossary, `design.md`, `docs/standards.md`, `wire-formats.md` and the changesets are updated. The core and context READMEs and the context guide say that tool selection is not an authorization boundary across a recovery from a `reply` save point (ADR 0016 §5): a caller who narrows effects per tenant also denies those calls in `beforeTool`.

### Tasks

| Task | Does | After |
|---|---|---|
| T1 | Research, this specification, ADR 0016, independent review and delta review; approval under the delegation; the decisions row for the optional journal field; the Beads tasks; follow-up tickets for per-message cache breakpoints, `redact` on evaluation events, an `allowed_tools` tool choice and `gen_ai.conversation.compacted` | — |
| T2 | Core: `prepareModel`, the `prepare-model` command and `prepared` input, the checks, the budget checks before and after the pipeline, recovery's worst case: FR-CTX1 to FR-CTX7, FR-CTX29, FR-CTX31. Then measure the core. | T1 |
| T3 | Core: `tool_not_offered` and the offered names in the run state (not serialized): FR-CTX8. Then measure the core. | T2 |
| T4 | Core: `ToolContext.reportUsage` and its journaling; otel and AG-UI checked on tool-phase usage: FR-CTX9 to FR-CTX11, FR-CTX30. Then the core tripwire. | T2 |
| T5 | `@lugos/context`: graph entry, size target, package files; `redaction`, `redactMessages`, `toolSelection`: FR-CTX15, FR-CTX16, FR-CTX26 | T3 |
| T6 | `compaction`: FR-CTX12 to FR-CTX14, FR-CTX32. Then the context tripwire. | T4, T5 |
| T7 | otel `redact` and the shared function: FR-CTX17, FR-CTX18. Then the otel tripwire. | T5 |
| T8 | `todoTool`: FR-CTX19 | T1 |
| T9 | `agentTool`: FR-CTX20 to FR-CTX24. Then the tools tripwire. | T4 |
| T10 | Cache-hint usage tests and documentation: FR-CTX25 | T1 |
| T11 | Documentation, usage tests, guide, the README and guide notes of NFR-CTX4 (selection is not an authorization boundary across a recovery), package counts from 14 to 15 (ADR 0016 §13), FR-GD1 amended, sizes, changesets, the FR-CTX0, FR-CTX27 and FR-CTX28 evidence; the milestone in exit. Glossary rows (ADR 0016, consequences): *request hook*, *prepared request*, *offered tools*, *usage report*, *compaction*, *summary*, *memo*, *tool selection*, *redaction*, *todo list*, *subagent*, *cache hint*, the run error code `request_invalid` (as `tool_call_missing` has one), `tool_not_offered` in the *Tool error* row, and `prepareModel` in the *Hook* row as a hook that makes no decision | T2 to T10 |
| T12 | The independent judge, then the maintainer's acceptance | T11 |

## Way of working

- **One milestone at a time.** Each milestone ends with a short report to the maintainer: evidence for every exit criterion, what changed in the design, and the next milestone.
- **Test first.** Observe red before green, and keep commits small.
- **Write ADRs** for every open design question when you reach it.
- **Keep `README.md` truthful.** When a feature ships, update its section. When a design changes, change the README in the same commit.
