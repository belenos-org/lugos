# ADR 0002 — Core runtime and provider contract (M1)

- **Status:** Accepted by the maintainer on 2026-11-29 at 22:08 (proposed and revised after two independent reviews the same day). Amended on 2026-11-30: [budget reduced to a mechanism](#amendment-2026-11-30-budget-reduced-to-a-mechanism)
- **Decider:** Jonathan Mercier (maintainer)
- **Sources:**
  - [README](../../README.md), [design](../context/design.md) and [requirements](../context/requirements.md);
  - [M1 specification](../context/plan.md#m1--specification-proposed-on-2026-11-29);
  - M1 research of 2026-11-29: the type definitions of a published, widely used language-model provider specification (version 4.0.39), the OpenAI OpenAPI description 2.3.0, `scaleway/docs-content` at commit `3ef4396`, and probes run in the pinned containers.

- **Code organisation:** how this contract is implemented (layers, the pure state machine, test architecture) is decided in [ADR 0003](0003-code-and-test-architecture.md).

## Context

M1 delivers three packages: `@lugos/core`, `@lugos/testing` and `@lugos/provider-openai-compatible`. The README describes their intent, but several behaviours are unspecified or contradictory. Examples: the number of event types, where the embedding and transcription ports live, what `deny` does in each hook, how a budget is checked before a model call, and the build and API-report tools that ADR 0001 deferred.

This ADR fixes them before any M1 code exists. Each choice is the smallest one that keeps the four promises: free software, no telemetry, no implicit network calls and ~~a small core~~ (no longer a promise since 2026-12-12, by the maintainer). Features whose value M1 cannot show are deferred.

## Decisions

### 1. Ports owned by the core

**`ModelPort`** is lugos's own interface. It mirrors the minimal subset of the published language-model specification V4. Nothing from that specification is imported, so an adapter in either direction stays lossless.

```ts
interface ModelPort {
  readonly id: string // 'provider:model'
  stream(request: ModelRequest): AsyncIterable<ModelStreamPart>
}
```

- **Request.** `ModelRequest` carries:
  - the messages: `system`, `user`, `assistant` and `tool` roles. M1 supports text, tool-call and tool-result parts; ~~file parts come when a consumer needs them~~ *(superseded by [ADR 0025](0025-multimodal-message-parts.md) on 2026-12-10: image and file parts in user messages and in tool content, M20)*;
  - the tools (name, description, JSON Schema input);
  - `toolChoice` and `responseFormat` (text, or JSON with a schema);
  - `maxOutputTokens`, `temperature` and `seed`;
  - an `AbortSignal`.
- **Stream parts.** `text-delta`, `tool-call` (the input as JSON text), `finish` and `error`. A `finish` part carries:
  - `finishReason`: `{ unified: 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other', raw?: string }`;
  - `usage?`: `{ inputTokens?: number, outputTokens?: number }`. Usage may be missing.
- **Streaming only.** The loop always streams, so there is no `generate` method.
- **Abort.** When the request's signal is aborted, iteration rejects with `signal.reason`, not wrapped (with `abort()` and no reason, that is a `DOMException` named `AbortError`), and no `text-delta` or `tool-call` part follows. A provider never wraps an abort in a `ProviderError`. The loop tells an abort (stop reason `aborted`) from a failure (`run.error`) by `signal.aborted`, never by the error's name. The contract suite of [ADR 0003](0003-code-and-test-architecture.md), section 5, checks it.

The core also owns these ports:

- **`EmbeddingPort`**: `embed({ values, dimensions?, signal })`, returning `{ embeddings, usage? }`.
- **`TranscriptionPort`**: `transcribe({ audio, mediaType, language?, signal })`, returning `{ text, segments, language? }`.
- **`Clock`**: `now()`.
- **`IdGen`**: `next()`.

`EmbeddingPort` and `TranscriptionPort` live in the core so that `rag` (M2) never depends on a provider. `Store`, `VectorPort` and `ApprovalStore` arrive with their milestones.

**Standard Schema.** The core declares `@standard-schema/spec` 1.1.0 (MIT, types only, no runtime code) as a dependency, so that published declarations resolve. This is allowed by `dependency-graph.json`.

### 2. Events and the run handle

- **The `AgentEvent` union has the 11 variants of [design.md](../context/design.md#event-model).** M1 never emits `object.delta`: partial structured output comes when a consumer needs it. The README is updated to list the variants.
- **Order.** `run.started` comes first. Then, for each step: `step.started`, followed by deltas, `tool.call`/`tool.result`, `decision` and `usage` events. The run ends with **exactly one** `run.finished` or `run.error`.
- **`RunHandle`** is a single-consumer `AsyncIterable<AgentEvent>` plus `result: Promise<RunResult>`.
  - When nobody iterates, `result` drains the stream itself.
  - A second iteration throws, and so does iterating after `result` has drained the stream.
  - `RunResult` holds `{ output?, usage, stopReason, state? }` (no `cost` since the amendment of 2026-11-30).
- **Errors.** A model or adapter failure ends the run with `run.error`, which carries a serializable `{ name, message, code? }`. Tool failures do not end the run (section 4).
- **Already-aborted signal.** A signal that is already aborted when `run` is called gives `run.started`, then `run.finished { stopReason: 'aborted' }`, without calling the model.

### 3. Budgets

> **Amended on 2026-11-30** ([below](#amendment-2026-11-30-budget-reduced-to-a-mechanism)): lugos computes no money. `maxCost`, `Money`, the price table and every cost were removed; the bullets on them are kept struck through as history.

- **Fields.** `Budget` is `{ maxSteps; maxInputTokens?; maxOutputTokens? }`. `maxSteps` is required. The token limits are totals for the whole run. ~~`maxCost?: Money`~~
- ~~**Money.** `Money` is `{ amount: number; currency: string }`.~~
- ~~**Prices.** They live only in a caller-supplied `PriceTable`, keyed by `ModelPort.id`, as amounts per million input and output tokens. lugos ships no prices.~~
- **Configuration errors.** `defineAgent` throws a `LugosConfigError` when `maxSteps` is not a positive integer or a token limit is not a non-negative integer. ~~It threw one when `maxCost` had no price for the model or another currency.~~
- **Input-token upper bound.** The core exports `requestByteLength(request)`: the UTF-8 byte length of `JSON.stringify` of the request without its signal.
  - It is used as the input-token upper bound of a model call.
  - It is conservative for byte-level tokenizers on text requests, which is what M1 supports. Templating done on the server side is not counted.
  - It may stop a run earlier than strictly necessary, never later. A caller-supplied token counter can be added when a consumer needs a tighter bound.
- **Before each model call**, lugos computes the request's `maxOutputTokens`. It is the largest integer that satisfies all of these:
  - it does not exceed the remaining output-token budget;
  - ~~with prices, `inputBound × inPrice + maxOutputTokens × outPrice` does not exceed the remaining money.~~

  If that value is below 1, or if `requestByteLength` exceeds the remaining input tokens, the run stops with `budget` **without calling the model**. A request that fits exactly is sent.
- **After each model call**, lugos adds the actual usage.
  - **When the provider reports no usage, the model call is charged at its worst case** (the input bound plus the request's `maxOutputTokens`). The `usage` event then carries `estimated: true`. Since the amendment, a reported count that is not a non-negative integer is treated as missing.
  - A reply discarded by a `guide` decision is still charged.
  - A `usage` event is emitted for each model call ~~, with `cost` when prices are known~~.
  - If any limit is reached, no further model call starts. The run stops with `budget` at the next step boundary.
- **Step limit.** Reaching `maxSteps` stops the run with `max_steps`. A step is one model call; a step discarded by `guide` counts.

### 4. Tool loop

- **Ownership.** The core owns a structural `Tool` interface:
  - `{ name, description, inputSchema, validate?, effect: 'read' | 'write' | 'external', needsApproval?, execute(input, ctx) }`;
  - `inputSchema` is JSON Schema;
  - `validate` is an optional Standard Schema validator;
  - `needsApproval` is a boolean or a predicate.
  - The `defineTool` helper (schema conversion, timeouts, result size limits) stays in `@lugos/tools` (M2).
- **Parallel calls.** When one model reply returns several tool calls, they run concurrently, at most `maxParallelTools` at a time (default 4, configurable). `tool.result` events and tool-result parts follow **call order**.
- **Aborting tools.** A tool receives `ctx.signal`. When the run is aborted, the loop does not wait for a tool that ignores its signal: the run ends with `aborted`, and the tool's late result is discarded.
- **Errors go back to the model.** These cases produce an error tool result, never a `run.error`:
  - a tool throws;
  - the tool name is unknown;
  - the input is invalid JSON or fails `validate`.
- **Untrusted content.** Tool results and user input are untrusted. They travel only in `tool` and `user` parts, never in the `system` role.
- **Context.** Tools receive `ctx: { context, signal, step, callId }`, where `context` is the caller's own value passed to `run(input, { context })`. lugos defines no `services` object.

### 5. Middleware decisions

- **Hooks.** Middleware may implement `beforeModel`, `afterModel`, `beforeTool` and `afterTool`. Each hook returns a `Decision`, possibly asynchronously:
  - `proceed`;
  - `deny { reason }`;
  - `guide { feedback }`;
  - `interrupt { request }`.
- **Order.** Hooks run in declaration order, and the first non-`proceed` decision short-circuits the rest. Every non-`proceed` decision emits a `decision` event.

| Hook | `deny` | `guide` | `interrupt` |
|---|---|---|---|
| `beforeModel` | The run ends with `denied`; the model is not called | The feedback is added as a user message, then the model is called | The run ends with `interrupted`, with state |
| `afterModel` | The run ends with `denied` | The reply is discarded, the feedback is added, and a new step starts | Not supported in M1 (`LugosConfigError` at run time) |
| `beforeTool` | The tool does not run; a denied result is sent back to the model | The tool does not run; the feedback is sent back as its result | The run ends with `interrupted`, with state |
| `afterTool` | The result is replaced by a denied result | The result is replaced by the feedback | Not supported in M1 (`LugosConfigError` at run time) |

### 6. Interrupt and resume

- **When a run is interrupted.** It happens when a tool's `needsApproval` holds, or when `beforeModel` or `beforeTool` returns `interrupt`.
- **Parallel batches.** When one call needs approval, the calls of the same batch that do not need it run first. Their results go into the state.
- **What the interrupt carries.** The run emits `interrupt { request, state }`, then ends with `interrupted`. The state is a versioned, JSON-safe `SerializedRunState` with:
  - `runId`, messages, the step count, usage, pending tool calls and completed tool results.
- **Resuming.** `run(undefined, { resume: state, approvals: { [requestId]: 'approved' | 'denied' } })` resumes in any process. It emits `run.started` with the **original** `runId`.
  - An approved tool call executes.
  - A denied tool call is sent back to the model as a denied result.
- **Equivalence (design invariant 5).** Compare the resumed run with a run where the same tool call is approved without interruption, both driven by the same model script (the resumed run consumes the remaining turns).
  - From the approved tool call's `tool.result` onward, the two event sequences are equal, ids excepted.
  - Ids are compared after normalisation: each distinct id is replaced by the rank of its first appearance.
- **Implementation.** `SerializedRunState` is a versioned projection of the state of the pure loop state machine (ADR 0003, section 2), so resuming restores data instead of following a second code path.
- **Persistence** belongs to `@lugos/hitl` (M2).

### 7. Structured output

- When an agent declares an `output` schema (Standard Schema with JSON Schema support, or a JSON Schema plus a validator), requests use `responseFormat: { type: 'json', schema }`. The provider maps it to `response_format: json_schema`. Scaleway documents this mode for all its chat models.
- The final text is parsed and validated. A failure ends the run with `run.error` (`code: 'output_invalid'`). There is no silent retry.
- Partial output events and a tool-forced fallback are deferred until a consumer needs them.

### 8. Retries and the provider

- **Own adapter.** The provider is lugos's own adapter on `fetch` and `eventsource-parser`. Reusing an existing third-party OpenAI-compatible adapter package was rejected for three reasons:
  - `dependency-graph.json` does not allow it;
  - it brings its own utility packages and dependency tree;
  - it has no transcription model, so an own adapter would be needed anyway.
- **Retries live only in the provider.** The agent loop never retries.
- **What is retried:** network errors, 408, 409, 429 and 5xx, at most `maxRetries` times (default 2).
  - The delay comes from `Retry-After`, then from exponential backoff with jitter.
  - The sleep and random functions are injectable for tests.
  - Aborts and other 4xx errors are never retried.
  - Parsing the `x-ratelimit-reset-*` headers waits for the live session to show what Scaleway sends.
- **Errors.** Both error envelopes are parsed (`{ error: { message, type, code } }` and the legacy `{ object: 'error', message, … }`) into a typed `ProviderError { status, code?, retryable }`.
- **Configuration.** `openAICompatible({ baseURL, apiKey: () => string, fetch?, headers?, maxRetries? })` has no default URL and no default model.
  - It reads the key at every request.
  - It uses the supplied `fetch`, or `globalThis.fetch` read at call time, never at construction.
  - It performs no I/O before a call.
- **Streaming.**
  - It always sends `stream: true` and `stream_options: { include_usage: true }`.
  - It parses SSE with `eventsource-parser` 4.1.3 (MIT, no dependencies).
  - Tool-call fragments are assembled by `index`.
  - Usage is taken from the last chunk that carries it, including a final chunk with empty `choices`.
  - A stream that ends without `[DONE]` and without a finish reason yields `finish { unified: 'interrupted' }`.
- **Money.** The provider reports tokens only. ~~The core computes cost, so money is handled in one place.~~ Since the amendment of 2026-11-30, lugos computes no money.
- **Transcription** posts multipart `FormData` (`file`, `model`, `language?`, `response_format`). It asks for `verbose_json` when segments are requested and returns `segments: []` when none are returned.

### 9. Test support (`@lugos/testing`)

- **Deterministic helpers.**
  - `fakeModel(script)`: scripted turns; an unscripted call throws.
  - `fixedClock(start, step?)` and `sequentialIds(prefix?)`.
- **`denyNetwork()`** lives in its own entry point, `@lugos/testing/deny-network`, which does not import the core.
  - It replaces `fetch`, `WebSocket` and `EventSource`, records attempts and returns `{ attempts, restore }`.
  - One root setup file installs it for every test file, through `bunfig.toml` `[test] preload` and Vitest `setupFiles`. After each file it asserts that there were 0 attempts.
  - `denyNetwork`'s own tests restore the suite instance, install a scoped one, then put the suite instance back.
  - Nothing is patched at import time. `podman --network=none` remains the second layer.
- **`recordReplay({ dir, mode: 'replay' | 'record' })`** returns a `fetch` function and never patches the global one.
  - Cassettes are JSON files, matched on method, URL and a normalized body.
  - In replay mode, a request with no matching cassette throws.
  - Recording redacts `Authorization`, `api-key` headers and key-like values.
  - A `check` step scans committed cassettes for key-like strings.
- **Test-only edges.** `dependency-graph.json` gains a `test` list for each package: edges allowed only from its `test/` files. The provider's tests may import `@lugos/testing`. The core's tests may not, because that would form a cycle and load two copies of the core; they use a small local scripted model.
- **The live smoke test** is a separate `live` stage of `ci-local.sh`, with network access. It is never part of `all` or of CI. The key is passed with `-e` from the caller's environment and never written to disk.

### 10. Build, API report, size report and examples (ADR 0001 §11)

- **Build.**
  - Each package has a `tsconfig.build.json` (composite, declaration, `rewriteRelativeImportExtensions`, `outDir: dist`, comments kept so that the SPDX header survives).
  - A root solution file drives `tsc -b`.
  - Package `exports` point to `dist`, and `files` is `["dist", "README.md"]`.
  - Every stage that tests or checks the code builds first, so a clean run never sees a stale `dist`.
  - `bun build` is rejected: it drops the SPDX header and needs a second tool.
- **Linking.** The root `package.json` lists every `@lugos/*` package as a `workspace:*` development dependency, so that examples and README checks resolve them.
- **API report.**
  - Each package's emitted declarations are concatenated into `api/<package>.d.ts`, which is committed. `check` fails on any difference.
  - `--update` regenerates the files on purpose.
  - api-extractor is rejected: two of its dependencies are `BlueOak-1.0.0`, which is outside the allow-list, and it ships a second TypeScript.
- **Size report.** `scripts/report-size.ts` prints each package's packed files, its gzip size and its non-test line count. It warns above the size targets.
- **README examples.** Every `ts` block of each package README is type-checked. Blocks tagged `ts runnable` are also executed by a test under both runners.
- **The "agent with one tool" example** lives in `examples/agent-with-tool/`. It uses a scripted model and runs as a test file under both runners. Its folder is included in type-checking and in the Vitest configuration.

## Consequences

- **Dependencies.** The core contains no runtime code from dependencies; it declares only the types-only `@standard-schema/spec`. The provider adds one runtime dependency, `eventsource-parser`.
- **Predictable behaviour.** Every behaviour of the loop listed above is specified and therefore testable. Budget checks are conservative, and missing usage is charged at the worst case. ~~so `maxCost` cannot be bypassed~~: the amendment of 2026-11-30 states what the limits really guarantee.
- **Documentation changes** (README and `AGENTS.md`), made in the same change as the code:
  - the README sections for `core`, `testing` and the provider are rewritten to the shipped API, including the signal in the request and the absence of `ctx.services`;
  - the README quick look marks `defineTool` as `@lugos/tools` (M2);
  - the port list in `AGENTS.md` gains `EmbeddingPort` and `TranscriptionPort`;
  - the README's `TurnContext` becomes `StepContext`, following the [glossary](../context/glossary.md).
- **Cassettes and live tests.** Until the maintainer approves a live session, the provider's cassettes are written from the documented wire formats. The live smoke test records real cassettes that replace them.
- **Verified by the live session of 2026-11-30 against Scaleway Generative APIs** (T14; observations in `packages/provider-openai-compatible/test/cassettes/live/observations.json`):
  - the serverless endpoint honours `stream_options.include_usage`: usage arrives in a final chunk with empty `choices`, earlier chunks carry `usage: null`;
  - it accepts `json_schema.strict: true` (the adapter does not send it yet);
  - `whisper-large-v3` returns `verbose_json` segments, plus `words` and a `usage` of type `duration`;
  - it sends `x-ratelimit-{limit,remaining,reset}-{requests,tokens}` headers, and `-audio-seconds` variants for transcription.

  The adapter handled each of these without change; replay tests over the live cassettes keep it so.
- **Deferred:**
  - ~~file message parts;~~ *(superseded by [ADR 0025](0025-multimodal-message-parts.md) on 2026-12-10)*
  - `object.delta` events;
  - `interrupt` from the `after*` hooks;
  - tool-forced structured output;
  - a caller-supplied token counter;
  - `x-ratelimit-reset-*` parsing.

## Amendment 2026-11-30: budget reduced to a mechanism

- **Decided by** the maintainer on 2026-11-30 at 11:05 (G4 in [decisions.md](../context/decisions.md)): cost caps and quotas are not lugos's responsibility. Implemented the same day as an amendment of this ADR and of the M1 budget criteria, because `maxCost` promised what it could not hold (`lugos-3aa`: a provider that reports more output tokens than the request's bound overran it).
- **Removed** from `@lugos/core`: `Budget.maxCost`, `Money`, `Price`, `PriceTable`, `AgentConfig.prices`, `cost` in the `usage` event, in `RunResult` and in `SerializedRunState`, and the cost term of the output bound. No new stop reason: `budget` stays for the token limits.
- **Kept:** `maxSteps`, and the optional `maxInputTokens` and `maxOutputTokens`, as section 3 describes. What they guarantee, worded honestly:
  - they are checked **before** each model call, against the usage counted so far; a model call starts only if its input bound fits the input tokens left, and its request carries the output tokens left as `maxOutputTokens`;
  - counted usage is what the provider reports. A count that is missing, negative, fractional, `NaN` or infinite is not trusted: it is replaced by its worst case (the input bound; the request's `maxOutputTokens`, or 0 without an output limit) and the usage is `estimated`;
  - lugos does not cut a reply short. A reply that reports more output tokens than its bound is counted as reported, so the run's total can exceed `maxOutputTokens` by that excess, visible in the model call's `usage` event; no further model call starts. An under-report cannot be detected;
  - tokens a model port spends on its own retries are counted only as far as the port reports them.
  No event flags the overrun: no criterion needs it, and the `usage` event already shows it.
- **Added:** `StepContext.usage`, the run's usage so far (the sum of its `usage` events, across resumes). A caller's quota or price policy is a `beforeModel` hook that reads it and denies the model call; the run then ends with `denied` and a `decision` event carrying the policy's reason. As with the token limits, the model call that crosses a caller's threshold is not cut short.
- **Consequences:** `@lugos/evals` drops `costUnder` (FR-SC4 is now about `schemaValid` alone); `@lugos/ag-ui`'s `lugos.usage` carries `{ usage }` only (FR-AG1). Criteria FR-C4, FR-B3 to FR-B7, FR-SC4 and FR-AG1 are amended in place in [plan.md](../context/plan.md), with their IDs kept.
