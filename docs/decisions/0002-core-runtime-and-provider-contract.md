# ADR 0002 — Core runtime and provider contract (M1)

- **Status:** Proposed (2026-11-29)
- **Decider:** Jonathan Mercier (maintainer)
- **Sources:**
  - [README](../../README.md), [design](../context/design.md) and [requirements](../context/requirements.md);
  - [M1 specification](../context/plan.md#m1--specification-proposed-on-2026-11-29);
  - M1 research of 2026-11-29: the published `@ai-sdk/provider` 4.0.39 type definitions, the OpenAI OpenAPI description 2.3.0, `scaleway/docs-content` at commit `3ef4396`, and probes run in the pinned containers.

## Context

M1 delivers three packages: `@lugos/core`, `@lugos/testing` and `@lugos/provider-openai-compatible`. The README describes their intent, but several behaviours are unspecified or contradictory. Examples: the number of event types, where the embedding and transcription ports live, what `deny` does in each hook, how a budget is checked before a call, and the build and API-report tools that ADR 0001 deferred.

This ADR fixes them before any M1 code exists. Each choice is the smallest one that keeps the four promises: free software, no telemetry, no implicit network calls and a small core.

## Decisions

### 1. Ports owned by the core

**`ModelPort`** is lugos's own interface. It mirrors the minimal subset of the published language-model specification V4. Nothing from that specification is imported, so an adapter in either direction stays lossless.

```ts
interface ModelPort {
  readonly id: string // 'provider:model', the key of the price table
  stream(request: ModelRequest): AsyncIterable<ModelStreamPart>
}
```

- **Request.** `ModelRequest` carries:
  - the messages: `system`, `user`, `assistant` and `tool` roles, with text, file, tool-call and tool-result parts;
  - the tools (name, description, JSON Schema input);
  - `toolChoice` and `responseFormat` (text, or JSON with a schema);
  - `maxOutputTokens`, `temperature`, `seed` and `stopSequences`;
  - an `AbortSignal`.
- **Stream parts.** `text-delta`, `tool-call` (the input as JSON text), `finish` and `error`. A `finish` part carries:
  - `finishReason`: `{ unified: 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other', raw?: string }`;
  - `usage`: `{ inputTokens?: number, outputTokens?: number }`.
- **Streaming only.** The loop always streams, so there is no `generate` method.

The core also owns these ports:

- **`EmbeddingPort`**: `embed({ values, dimensions?, signal })`, returning `{ embeddings, usage? }`.
- **`TranscriptionPort`**: `transcribe({ audio, mediaType, language?, signal })`, returning `{ text, segments, language? }`.
- **`Clock`**: `now()`.
- **`IdGen`**: `next()`.

`EmbeddingPort` and `TranscriptionPort` live in the core so that `rag` (M2) never depends on a provider. `Store`, `VectorPort` and `ApprovalStore` arrive with their milestones.

### 2. Events and the run handle

- **The `AgentEvent` union has the 11 variants of [design.md](../context/design.md#event-model).** The README is updated to list them.
- **Order.** `run.started` comes first. Then, for each step: `step.started`, followed by deltas, `tool.call`/`tool.result`, `decision` and `usage` events. The run ends with **exactly one** `run.finished` or `run.error`.
- **`RunHandle`** is a single-consumer `AsyncIterable<AgentEvent>` plus `result: Promise<RunResult>`.
  - When nobody iterates, `result` drains the stream itself.
  - A second iteration throws.
  - `RunResult` holds `{ output?, usage, cost?, stopReason, state? }`.
- **Errors.** A model or adapter failure ends the run with `run.error`, which carries a serializable `{ name, message, code? }`. Tool failures do not end the run (section 4).

### 3. Budgets

- **Fields.** `Budget` is `{ maxSteps; maxInputTokens?; maxOutputTokens?; maxCost?: Money }`. `maxSteps` is required. The token limits are totals for the whole run.
- **Money.** `Money` is `{ amount: number; currency: string }`.
- **Prices.** They live only in a caller-supplied `PriceTable`, keyed by `ModelPort.id`, as amounts per million input and output tokens. lugos ships no prices.
- **Configuration errors.** `defineAgent` throws a `LugosConfigError` in two cases:
  - `maxCost` is set but the price table has no entry for the model;
  - the price table and `maxCost` use different currencies.
- **Before each model call**, lugos computes a worst case:
  - the **input-token upper bound** is the UTF-8 byte length of the serialized request (for byte-level tokenizers, a token covers at least one byte);
  - the **output-token bound** is the request's `maxOutputTokens`, set to the largest value that fits both the remaining output-token budget and the remaining money.
  - If no positive output bound fits, or if the input bound exceeds the remaining input tokens, the run stops with `budget` **without calling the model**.
- **After each call**, lugos records the actual usage and emits a `usage` event (with `cost` when prices are known). If a limit is reached, no further call starts.
- **Step limit.** Reaching `maxSteps` stops the run with `max_steps`.

### 4. Tool loop

- **Ownership.** The core owns a structural `Tool` interface:
  - `{ name, description, inputSchema, validate?, effect: 'read' | 'write' | 'external', needsApproval?, execute(input, ctx) }`;
  - `inputSchema` is JSON Schema;
  - `validate` is an optional Standard Schema validator;
  - `needsApproval` is a boolean or a predicate.
  - The `defineTool` helper (schema conversion, timeouts, result size limits) stays in `@lugos/tools` (M2).
- **Parallel calls.** When a turn returns several tool calls, they run concurrently, at most `maxParallelTools` at a time (default 4, configurable). `tool.result` events and tool-result parts follow **call order**, so the output is deterministic whatever the completion order.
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
| `afterModel` | The run ends with `denied` | The reply is discarded, the feedback is added, and a new step starts (it counts towards `maxSteps`) | The run ends with `interrupted`, with state |
| `beforeTool` | The tool does not run; a denied result is sent back to the model | The tool does not run; the feedback is sent back as its result | The run ends with `interrupted`, with state |
| `afterTool` | The result is replaced by a denied result | The result is replaced by the feedback | The run ends with `interrupted`, with state |

### 6. Interrupt and resume

- **When a run is interrupted.** It happens when a tool's `needsApproval` holds, or when a hook returns `interrupt`.
- **What the interrupt carries.** The run emits `interrupt { request, state }`, then ends with `interrupted`. The state is a versioned, JSON-safe `SerializedRunState`:
  - messages, step, usage, pending calls and the ids already issued.
- **Resuming.** `run(undefined, { resume: state, approvals: { [requestId]: 'approved' | 'denied' } })` resumes in any process.
  - An approved call executes.
  - A denied call is sent back to the model as a denied result.
  - Given the same model script, the events after the resume equal those of a run that approved the call directly (design invariant 5).
- **Persistence** belongs to `@lugos/hitl` (M2).

### 7. Structured output

- When an agent declares an `output` schema (Standard Schema with JSON Schema support, or a JSON Schema plus a validator), requests use `responseFormat: { type: 'json', schema }`. The provider maps it to `response_format: json_schema`. Scaleway documents this mode for all its chat models.
- The final text is parsed and validated. A failure ends the run with `run.error` (`code: 'output_invalid'`). There is no silent retry.
- `object.delta` events are best-effort partial parses.
- A tool-forced fallback for models without JSON mode is deferred until a consumer needs it.

### 8. Retries and the provider

- **Retries live only in the provider.** The agent loop never retries.
- **What is retried:** network errors, 408, 409, 429 and 5xx, at most `maxRetries` times (default 2).
  - The delay comes from `Retry-After`, then from `x-ratelimit-reset-*` (for example `250ms`), then from exponential backoff with jitter.
  - The sleep and random functions are injectable for tests.
  - Aborts and other 4xx errors are never retried.
- **Errors.** Both error envelopes are parsed (`{ error: { message, type, code } }` and the legacy `{ object: 'error', message, … }`) into a typed `ProviderError { status, code?, retryable }`.
- **Configuration.** `openAICompatible({ baseURL, apiKey: () => string, fetch?, headers?, maxRetries? })` has no default URL and no default model.
  - It reads the key at every request.
  - It uses only the supplied `fetch`, or `globalThis.fetch` at call time.
  - It performs no I/O before a call.
- **Streaming.**
  - It always sends `stream: true` and `stream_options: { include_usage: true }`.
  - It parses SSE with `eventsource-parser` 4.1.3 (MIT, no dependencies).
  - Tool-call fragments are assembled by `index`.
  - Usage is taken from the last chunk that carries it, which covers both final-chunk and cumulative styles.
  - A stream that ends without `[DONE]` and without a finish reason yields `finish { unified: 'interrupted' }`.
- **Money.** The provider reports tokens only. The core computes cost, so money is handled in one place.
- **Transcription** posts multipart `FormData` (`file`, `model`, `language?`, `response_format`). It asks for `verbose_json` when segments are requested and returns `segments: []` otherwise.

### 9. Test support (`@lugos/testing`)

- **Deterministic helpers.**
  - `fakeModel(script)`: scripted turns; an unscripted call throws.
  - `fixedClock(start, step?)` and `sequentialIds(prefix?)`.
- **`denyNetwork()`** replaces `fetch`, `WebSocket` and `EventSource`, records attempts and returns `{ attempts, restore }`.
  - It is installed once for the whole suite, through `bunfig.toml` `[test] preload` and Vitest `setupFiles`.
  - It never patches anything at import time.
  - `podman --network=none` remains the second layer.
- **`recordReplay({ dir, mode: 'replay' | 'record' })`** returns a `fetch` function and never patches the global one.
  - Cassettes are JSON files, matched on method, URL and a normalized body.
  - In replay mode, a request with no matching cassette throws.
  - Recording redacts `Authorization`, `api-key` headers and key-like values, and a test checks the redaction.
- **Test topology.** The core's own tests use a small local scripted model. They do not use `@lugos/testing`, which would create a dependency cycle and load two copies of the core. `@lugos/testing` has its own tests, which drive the core through its public API.

### 10. Build, API report, size report and examples (ADR 0001 §11)

- **Build.**
  - `tsc -b` with project references emits per-file ESM and `.d.ts` into `dist/`.
  - Package `exports` point to `dist`.
  - `check` builds first.
  - `bun build` is rejected: it drops the SPDX header and needs a second tool.
- **API report.**
  - Each package's emitted declarations are concatenated into `api/<package>.d.ts`, which is committed. `check` fails on any difference.
  - `--update` regenerates the files on purpose.
  - api-extractor is rejected: two of its dependencies are `BlueOak-1.0.0`, which is outside the allow-list, and it ships a second TypeScript.
- **Size report.** `scripts/report-size.ts` runs `bun pm pack` for each package and prints the files and the gzip size.
- **README examples.** The `ts` blocks of each package README are extracted. They are type-checked in `check` and executed by a test under both runners.
- **The "agent with one tool" example** lives in `examples/agent-with-tool/`. It uses a scripted model by default and runs on Bun and Node.

## Consequences

- **The core stays dependency-free.** Only the provider adds a runtime dependency (`eventsource-parser`).
- **Behaviour is predictable.** Every behaviour of the loop listed above is specified and therefore testable. Budget checks are conservative: a byte-based upper bound may stop a run earlier than strictly necessary, and never later.
- **Documentation changes.**
  - The README sections for `core`, `testing` and the provider are rewritten to the shipped API.
  - The README quick look marks `defineTool` as `@lugos/tools` (M2).
  - The port list in `AGENTS.md` and the README gains `EmbeddingPort` and `TranscriptionPort`.
- **Cassettes and live tests.** Until the maintainer approves a live session, the provider's cassettes are written from the documented wire formats. The live smoke test records real cassettes that replace them.
- **Still unverified, settled by the live session:**
  - whether Scaleway's serverless endpoint honours `stream_options.include_usage`;
  - whether it accepts `json_schema.strict`;
  - whether it returns `verbose_json` segments for `whisper-large-v3`.

  The adapter handles every variant.
