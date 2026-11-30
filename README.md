# lugos

**A small, free-software TypeScript SDK for building AI agents you can trust in production.**

`lugos` is named after *Lugus* (*Lugos*), the Gaulish god of all crafts and skills; the name also echoes the Greek *logos*, word and reason. It weaves models, tools, retrieval, human review and user interfaces into agents that are **predictable, testable and cheap to run**. It is built for Bun and Web-standard runtimes and works with any OpenAI-compatible inference API.

> **Status: pre-alpha, not published.** Milestones M0 to M3 are accepted; M4 (trusted conversation) is in exit, awaiting acceptance. `@lugos/core`, `@lugos/testing`, `@lugos/provider-openai-compatible`, `@lugos/tools`, `@lugos/rag`, `@lugos/hitl`, `@lugos/ag-ui`, `@lugos/a2ui`, `@lugos/elysia` and `@lugos/evals` exist in this repository, and their sections below describe the shipped API. Every other package, and anything marked *Planned*, describes the intended design. Names and signatures may change before `1.0`.

**Vendor-neutral, no premium tier.** lugos has a single edition, released in full as free software: no paid tier, no hosted service it depends on, no toll on usage. It favours no vendor: every model, store and service is an adapter that your application constructs and passes in, and any endpoint that speaks the OpenAI-compatible wire format works the same way.

---

## Why lugos

- **Free software, all the way down.** Every package is released under the [CeCILL-C](#license) license. There is no "enterprise" edition, no feature locked behind a hosted service and no licence key.
- **Zero telemetry and no implicit network calls.** lugos never sends anything anywhere on its own. Every outbound request goes through an adapter that *you* construct and pass in. There is no default model and no string that silently resolves to a remote gateway.
- **Bun-first, Web-standard.** The core uses only Web-standard APIs such as `AbortSignal`, `TextEncoder` and `crypto.randomUUID`, with no `node:*` imports. It is tested on Bun and Node.
- **Ports and adapters.** The core only knows interfaces: `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `VectorPort`, `ApprovalStore`, `ConversationStore`, `Clock` and `IdGen` today, and more ports, such as a run store (M5), with the milestones that need them. Your domain stays yours: lugos provides mechanisms, never business policies.
- **Small core, optional packages.** There is no central god-object. You install only what you use, and each package is independent.
- **Events first.** Every run is a typed stream of events. The final result is derived from the stream, so streaming UIs, logs and tests all see the same thing.
- **Deterministic by design.** Clock, ids and model are injectable. Record-and-replay cassettes and a scripted fake model make the whole test suite run offline.
- **Budgets are first-class.** Every run has limits on steps and tokens and stops with an explicit reason when one is reached. lugos computes no money: prices, cost caps and quotas are your policy, applied in a hook that sees the run's usage.

---

## Packages

| Package | Purpose | Status |
|---|---|---|
| [`@lugos/core`](#lugos-core) | Agents, the tool loop, budgets, cancellation, middleware decisions, the event stream (M1); tool-only answers, held text, conversations, elicitation (M4) | M1, M4 |
| [`@lugos/provider-openai-compatible`](#lugos-provider-openai-compatible) | Chat, embeddings and audio transcription against any OpenAI-compatible endpoint | M1, M2, M4 |
| [`@lugos/tools`](#lugos-tools) | Typed tool definitions, input and output validation, effects, timeouts, result size caps | M2 |
| [`@lugos/rag`](#lugos-rag) | Markdown chunking, idempotent indexing, retrieval with mandatory filters, citations and abstention (M2); a grounding guard (M3) | M2, M3 |
| [`@lugos/hitl`](#lugos-hitl) | Persisted approval requests with the tool's effect and the request's reason, review queues, expiry, runs resumed once after a restart; the `ask` tool and elicitations bound to their asker (M4) | M2, M3, M4 |
| [`@lugos/ag-ui`](#lugos-ag-ui) | A run's events as AG-UI events, Server-Sent Events framing, a Web-standard request handler with resumes and activities; conversations and elicitation interrupts (M4) | M3, M4 |
| [`@lugos/a2ui`](#lugos-a2ui) | A2UI v1.0 surfaces from tool results, checked against the application's closed catalogue | M3 |
| [`@lugos/elysia`](#lugos-elysia) | An Elysia plugin serving agents over AG-UI, with approvals and elicitations answered through a resume, and server-side conversations | M3, M4 |
| [`@lugos/evals`](#lugos-evals) | Deterministic scorers and golden-set reports (M2); JSONL datasets, Markdown reports and CI thresholds (M4) | M2, M4 |
| [`@lugos/otel`](#lugos-otel) | Opt-in OpenTelemetry instrumentation following the pinned GenAI semantic conventions | planned (M6) |
| [`@lugos/mcp` and `@lugos/a2a`](#lugos-mcp-and-lugos-a2a) | A Model Context Protocol client (M6) and an Agent-to-Agent client (M7) | planned (M6, M7) |
| [`@lugos/testing`](#lugos-testing) | Fake models, record and replay, network denial, fixed clock and ids, seeded randomness, an offline embedder, vector store and conversation store, contract suites | M1 to M4 |

```text
core  <- provider-openai-compatible
core  <- tools
core  <- hitl, rag, evals, otel, testing
core  <- ag-ui, a2ui, mcp, a2a
core + ag-ui + hitl <- elysia
```

---

## Quick look

```ts
import { defineAgent, type ToolContext } from '@lugos/core'
import { openAICompatible } from '@lugos/provider-openai-compatible'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

// Your own services, passed to every tool through the run's context.
type Services = { events: { search(query: { city: string; date: string }): Promise<string[]> } }
declare const services: Services
declare function readSecret(name: string): string // your secret store

const provider = openAICompatible({
  name: 'my-provider',
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'), // read at every request, never stored
})

const findEvents = defineTool({
  name: 'find_events',
  description: 'List published cultural events in a city for a given date.',
  input: z.object({ city: z.string(), date: z.string() }),
  effect: 'read',
  timeoutMs: 5_000,
  maxResultBytes: 8_000,
  execute: ({ city, date }, { context }: ToolContext<Services>) => context.events.search({ city, date }),
})

const guide = defineAgent<Services>({
  name: 'guide',
  instructions: 'Answer only from the tools. If nothing relevant is found, say so.',
  model: provider.chat('my-model'),
  tools: [findEvents],
  budget: { maxSteps: 6, maxOutputTokens: 800 },
})

const run = guide.run('What can I see in Paris on Saturday afternoon?', { context: services })
for await (const event of run) {
  if (event.type === 'text.delta') console.log(event.delta)
}
const { output, usage, stopReason } = await run.result
console.log(output, usage, stopReason)
```

---

## Features

### `@lugos/core`

The run loop: the model decides, tools act, middleware governs. See the [package README](packages/core/README.md) for the full API.

- **`defineAgent`.** Name, static instructions, model, tools, middleware, optional typed output, budget, and injectable `clock` and `ids`. It validates the configuration and performs no I/O.
- **Model-driven tool loop.** The model chooses tools. The tool calls of one reply run concurrently (`maxParallelTools`, default 4), and their results go back to the model in call order until it answers or a limit is reached. An unknown tool, invalid input, a thrown error or a denial goes back to the model as a coded tool error `{ code, message }` (`unknown_tool`, `input_invalid`, `tool_failed`, `denied`, and `output_invalid` or `tool_timeout` from `@lugos/tools`); a tool can return one itself with `toolError(code, message)`, and `isToolError(value)` tells such a value from a plain object of the same shape.
- **Tools receive the caller's context.** `agent.run(input, { context, signal, model? })` passes `context` to every tool as `ctx: { context, signal, step, callId }` and to every hook. There is no service locator: your services travel in `context`. `model` replaces the agent's model for one run, with the same `id`, for example to use the end user's own key.
- **Budgets as a mechanism.** `maxSteps`, `maxInputTokens` and `maxOutputTokens`, checked before each model call against the usage counted so far; the request carries the output tokens left. A model call that reports no usage, or an invalid count, is charged at its worst case and marked `estimated`; a model call that was never sent (`requestSent: false`) is not charged. A reply that reports more than its bound is counted as reported, so the run can go over `maxOutputTokens` once, visibly in that call's `usage` event, and no further model call starts. Hooks see the run's usage (`ctx.usage`): a price cap or a quota is a `beforeModel` hook of yours that denies. A run always ends with an explicit `stopReason`: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`, or with `run.error` and a stable code such as `model_incomplete`, `tool_call_missing` or `conversation_failed`.
- **Middleware decisions.** Hooks before and after every model call and every tool call. Each hook receives a `StepContext { runId, step, messages, usage, context }`, where `usage` is the run's usage so far, and returns a `Decision`:
  - `proceed` lets the step run;
  - `deny` stops the step with a reason;
  - `guide` sends feedback to the model so it reconsiders;
  - `interrupt` pauses the run for a human (from `beforeModel` and `beforeTool`).
- **Interrupt and resume.** A tool call with `needsApproval`, or an `interrupt` decision, ends the run with `interrupted` and a versioned, JSON-safe `SerializedRunState`. `agent.run(undefined, { resume: state, approvals })` **resumes it later, in another process**, with the same `runId`, and the budget still holds across the pause. An approved answer may carry an edited input; a denied one may carry a reason, which goes back to the model. `@lugos/hitl` persists the requests in between.
- **Tool-only answers.** `toolChoice` (`'auto'`, `'none'`, `'required'` or one named tool) is sent with every model request. `endOn` names an **end tool**: the value that tool returned, once `afterTool` lets it through, ends the run with `end` and is the run's output. Its errors, denials and hook-built values go back to the model, which repairs them within `maxSteps`. With `endOn` the run is in tool-only answer mode: no `text.delta` is ever emitted, and a complete reply without a tool call ends the run with `run.error` code `tool_call_missing`. The loop enforces this whatever the provider does with `toolChoice`: a provider may ignore `tool_choice`, and an `afterModel` hook that guides a text-only reply gives the model a second attempt. Give the end tool an output schema (only `defineTool` tools with an `output` schema are validated), so that only a valid value can end the run.
- **Held text.** With `streamText: 'held'`, a reply's text reaches no event until `afterModel` proceeds; it is then emitted as one `text.delta`. A guided, denied, incomplete or aborted reply emits no text. The default, `'live'`, streams each delta as it arrives.
- **Conversations.** `agent.run(input, { conversation: { store, id, last? } })` loads the last `last` exchanges (default 10) of conversation `id` from a `ConversationStore` before the first step, as `user` and `assistant` messages: the only history that reaches the model comes from the store, never from a client. A run that ends with `end` appends one exchange `{ runId, input, output }`; that append is the run's commit point, and a store that fails ends the run with `run.error` code `conversation_failed`. A resume appends to the conversation its state carries. Derive the `id` from your authenticated user and the thread, for example `JSON.stringify([user, threadId])`, never from the thread alone. Overlapping runs of one conversation append in the order they finish.
- **Elicitation.** A tool with `elicitation(input)` asks the user a question with an MCP form (`{ message, requestedSchema }`) instead of acting: its call interrupts, and the resume `{ answer: 'approved', content }` runs it once with `ctx.answer` equal to `content`; `{ answer: 'denied', action: 'decline' | 'cancel' }` gives the model a denied result. `askTool()` in `@lugos/hitl` is the ready-made one.
- **Structured output.** With an `output` schema (a Standard Schema that also provides its JSON Schema, or a JSON Schema plus a Standard Schema validator), the model is asked for JSON and the run's `output` is the validated, typed value.
- **Cancellation** through `AbortSignal`: the signal travels in every model request and tool context, and the run ends at once with `aborted`.
- **Typed event stream** (`AgentEvent`), with 11 event types: `run.started`, `step.started`, `text.delta`, `object.delta` (declared, not emitted yet), `tool.call`, `tool.result`, `decision`, `interrupt`, `usage`, `run.finished` and `run.error`. `run.result` is folded from the same events.

```ts
import type { AssistantMessage, Message, ModelRequest, ModelStreamPart, ToolCall, ToolResult, Usage } from '@lugos/core'

export interface ModelPort {
  readonly id: string // 'provider:model'
  stream(request: ModelRequest): AsyncIterable<ModelStreamPart> // request.signal cancels it
}

export type Decision =
  | { kind: 'proceed' }
  | { kind: 'deny'; reason: string }
  | { kind: 'guide'; feedback: string }
  | { kind: 'interrupt'; reason: string }

export interface Middleware<Context = unknown> {
  beforeModel?(ctx: StepContext<Context>): Decision | Promise<Decision>
  afterModel?(ctx: StepContext<Context>, reply: AssistantMessage): Decision | Promise<Decision>
  beforeTool?(ctx: StepContext<Context>, call: ToolCall): Decision | Promise<Decision>
  afterTool?(ctx: StepContext<Context>, call: ToolCall, result: ToolResult): Decision | Promise<Decision>
}

export type StepContext<Context = unknown> = {
  runId: string
  step: number
  messages: readonly Message[]
  usage: Usage // the run's usage so far
  context: Context
}
```

### `@lugos/provider-openai-compatible`

One adapter for any OpenAI-compatible inference API, whether hosted in the EU or self-hosted. See the [package README](packages/provider-openai-compatible/README.md).

- **Chat completions** with SSE streaming, tool calls and JSON-schema structured output.
- **Embeddings** in batches, returned in input order.
- **Audio transcription** (`/audio/transcriptions`, multipart upload), for dictation and voice input.
- **Resilience.** Retries with exponential backoff and jitter, `Retry-After` support, and cancellation through the request's signal.
- **Usage reporting.** Reported tokens are mapped to `Usage`.
- **Output-token field.** `maxTokensField` chooses the chat request field that carries the output-token limit: `'max_tokens'`, the default, or `'max_completion_tokens'` for endpoints that ignore `max_tokens`.
- **Bring your own `fetch`**, for proxies, tests, edge runtimes or request signing. No default URL, model or key.
- **Authentication modes.** Credentials come only from the caller and are resolved before every attempt, retries included; they never reach events, `RunResult` or serialized run state.
  - *Application key:* `apiKey` returns the key, sent as `Authorization: Bearer <key>`.
  - *Personal key per run:* build a model with `provider.chat(modelId, { apiKey })` and pass it as `RunOptions.model`; it must have the same `id` as the agent's model.
  - *Short-lived tokens:* `apiKey` and `headers` are `Resolvable`, so they may be asynchronous; they receive the request's `signal`, and caching is up to your callback.
  - *Custom and tenant headers:* `headers`, an object or a callback, applied after `apiKey`, so `{ 'api-key': key }` works without `apiKey`.
  - *Request signing:* in a `fetch` you pass.
  - *No key:* without `apiKey` and without an `authorization` header, requests carry no `Authorization` header, for local servers.
  - When a credential cannot be resolved, nothing is sent or retried: the model call fails with `ProviderError` code `credentials_unavailable`, `retryable: false`, and is not charged.

```ts
import { openAICompatible } from '@lugos/provider-openai-compatible'

declare function readSecret(name: string): string // your secret store
declare function userKey(): Promise<string> // the end user's own key, if any

const provider = openAICompatible({
  name: 'my-provider',
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})
provider.chat('my-model') // ModelPort, id 'my-provider:my-model'
provider.chat('my-model', { apiKey: () => userKey() }) // same id, a personal key: pass it as RunOptions.model
provider.embedding('my-embedding-model') // embed({ values, dimensions?, signal }) => { embeddings, usage? }
provider.transcription('my-speech-model') // transcribe({ audio, mediaType, language?, signal }) => { text, segments, language? }
openAICompatible({ baseURL: 'http://localhost:8080/v1' }) // a local server, no key
openAICompatible({ baseURL: 'https://inference.example.com/v1', maxTokensField: 'max_completion_tokens' })
```

### `@lugos/tools`

Tools are typed, bounded and honest about what they do. See the [package README](packages/tools/README.md).

- **`defineTool`** returns a plain core `Tool`, so any agent accepts it.
- **Schemas.** The input is a Standard Schema that also implements Standard JSON Schema (for example `zod` 4), or a JSON Schema plus a Standard Schema validator. The model sees its draft 2020-12 JSON Schema, the input is validated before `execute` runs, and `execute` receives it typed. An optional `output` schema validates the result: a refused value goes back as `output_invalid` and the run continues. A `toolError(…)` value passes through unchanged; a plain `{ code, message }` object is a value, checked by the schema. Only tools with an `output` schema have their results validated, so give one to an end tool.
- **Declared effect.** Each tool declares `effect: 'read' | 'write' | 'external'`; `needsApproval` is a boolean or a predicate on the input.
- **Limits.** `timeoutMs` aborts the tool's signal and returns `tool_timeout`, even if `execute` ignores the signal; the timeout signal is injectable for tests. `maxResultBytes` replaces an oversized result with `{ truncated: true, originalBytes, preview }`, valid JSON that never splits a character.

### `@lugos/rag`

Retrieval that can't be talked out of its boundaries. See the [package README](packages/rag/README.md).

- **Mandatory filters.** A retriever's mandatory filter, such as `[{ status: 'published' }]` or a function of the run's `context`, always comes first; caller and model clauses are added after it and can never replace it. Every hit is checked again, so even a vector store that ignores filters cannot leak a passage. An empty mandatory filter throws.
- **Citations and abstention.** Every passage carries `id`, `documentId`, `content`, `similarity` and the `source` metadata you choose to expose. Below `minSimilarity`, which you calibrate for your embedding model, the result is `{ abstain: true, passages: [] }`.
- **`retrievalTool(retriever)`** exposes the retriever to an agent as a `read` tool, named `search` by default.
- **Grounding guard.** `groundedCitations({ cited })` is a middleware that discards a reply citing a passage id that no earlier search of the run returned, and guides the model with feedback naming those ids. The mandatory filter guards retrieval; the guard keeps the model from citing a passage it never saw, such as a guessed draft id.
- **Markdown chunking.** `chunkMarkdown` cuts on headings, paragraphs, lines and words, with size and overlap, never splits fenced code, and records each chunk's heading path. It is deterministic.
- **Idempotent indexing.** `indexDocuments` re-embeds a document only when its fingerprint changes (its normalized text, metadata, chunk options and embedding model id) and replaces it atomically.
- **Vector-store agnostic** through the core's `VectorPort`; `vectorPortContract` from `@lugos/testing/contracts` checks your adapter.

### `@lugos/hitl`

Humans stay in charge of what matters. See the [package README](packages/hitl/README.md).

- **Approval desk.** `createApprovals({ store, clock })` records the approval requests of an interrupted run with assignees and a time to live, answers them, lists each assignee's queue and returns the options to resume the run.
- **What the reviewer sees.** Each record carries the tool's `effect` (`read`, `write` or `external`; none for a `beforeModel` interrupt) and the request's own reason as `requestReason`, apart from the reason of a denied answer.
- **Statuses.** A request moves from `pending` to exactly one of `approved`, `edited` (approved with a new input), `denied` or `expired`. The actor and time of each answer are recorded; repeating the same answer is harmless, and a different one is a conflict.
- **Expiry needs no timer.** A pending request past its `expiresAt` reads as `expired` and resumes as denied.
- **Survives a restart, resumes once.** Storage is any `ApprovalStore` adapter. The bundled `memoryApprovalStore` serializes with `toJSON()` and comes back with `memoryApprovalStore.fromJSON(json)`, so an approval given after a restart resumes the run with its original `runId`. Resuming claims the run by compare-and-set, so an approved tool never runs twice. `resumeOptions(runId, { agent })` reads a run recorded by another agent as missing, before any claim, so it never resumes with the wrong agent's tools.
- **Questions to the user.** `askTool()` is a `read` tool, named `ask` by default, whose input is an MCP 2026-07-28 form request (`message`, `requestedSchema` limited to MCP's flat primitives); any other input gets `input_invalid` and nothing is asked. A valid call interrupts with an elicitation; the accepted answer is checked with `checkElicitation(requestedSchema, content)`, and the resumed `ask` call gives the model MCP's `{ action: 'accept', content }`. A declined or cancelled answer gives the model a denied result.
- **Bound to the asker.** `desk.record(events, { assignees, ttlMs, asker })` assigns an elicitation to its asker alone, whatever `assignees` says; an answer from anyone else returns `{ kind: 'forbidden' }`, and content that does not fit the form returns `{ kind: 'invalid' }`, both without writing. The asker is the actor of the request whose execution raised the question, so a reviewer's resume that leads the model to ask asks the reviewer. Without the desk (the core alone has no actor), binding an answer to its asker is your application's job.
- **Release.** `resumeOptions` returns the claimed `version`; when the claimed run could not start, `desk.release(runId, version)` gives the claim back, and the same resume can be sent again.
- **Trust boundaries.** `ask` messages and form titles are model text: a `beforeTool` hook can guard or deny them before anything is asked. A form must never ask for passwords, API keys, access tokens or payment credentials; lugos cannot detect such a request. MCP `default` values let the model pre-fill a form, which the user reviews before submitting.
- **Double execution until M5.** A claim is released only when the run could not start. A run claimed by a process that dies mid-run stays claimed, and resuming it from another copy of its state risks running its tools twice.
- *Planned (M5):* durable runs get their own store, with leases, claim expiry and idempotency keys.

### `@lugos/evals`

Measure an agent offline. See the [package README](packages/evals/README.md).

- **Deterministic scorers:** `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, and `schemaValid`, plus `defineScorer` for your own. A scorer reads a run's events and `RunResult` and returns a score in [0, 1].
- **Unscorable cases** are reported as *not scored*, never silently as zero.
- **`runGoldenSet({ cases, run, scorers })`** runs the cases one after another and returns a JSON report with, per scorer, the mean over scored cases and the scored and not-scored counts. A deterministic run gives the same report every time.
- **Example.** [`examples/golden-set`](examples/golden-set/README.md) runs a 30-question golden set offline, with a scripted model and a deterministic embedder.
- **Datasets.** `readCases(text)` reads JSONL text (one case per line, in file order) that you version with your code; a malformed line or a repeated `id` throws `LugosConfigError` naming the line. It touches no file system.
- **Markdown reports.** `formatReport(report)` renders a report as deterministic Markdown, with no date: the same report gives the same bytes.
- **CI thresholds.** `checkThresholds(report, { [scorer]: minimum })` returns one check per scorer; a scorer with no scored case fails, and not-scored cases never count as 0. Failing the CI job is your script's decision.
- **No packaged LLM judge.** A scorer is an asynchronous function: write one over your own model with `defineScorer`.

### `@lugos/otel`

*Planned (M6).*

- **Opt-in tracing** following a pinned version of the OpenTelemetry GenAI semantic conventions.
- **No bundled exporter.** You pass your own tracer. Message content is **not recorded** unless you enable it explicitly.

### `@lugos/ag-ui`

Streams a run to any AG-UI 1.0 client. See the [package README](packages/ag-ui/README.md).

- **`aguiEvents`** is a pure mapping of a run's events to AG-UI events, with the client's `threadId` and `runId`: text messages, steps, tool calls and results, usage as a `CUSTOM` event, and a clean end (`success`, `cancelled`, `interrupt` or `RUN_ERROR`). The same events always give the same AG-UI events.
- **`aguiHandler`** takes a `Request` whose body is a `RunAgentInput` and returns a `Response` streaming Server-Sent Events, one event per frame, on any Web-standard server. The application's `start` hook chooses the input, context and per-run model, or refuses with a `Response` such as 401 or 429.
- **Interrupts and resumes.** An interrupted run ends with an AG-UI interrupt outcome, one interrupt per approval request, carrying the request's reason, its expiry and the tool's effect. The `interrupts` hook that records them receives the request context of the AG-UI run that raised them. A body with `resume` entries resumes the run; a resumed run is detached from the client, so an approved tool is never left half done. When a claimed run cannot start, the handler calls the `release` that the `resume` hook returned before answering 500, so the same resume can be sent again.
- **Elicitation interrupts.** An elicitation maps to an interrupt with `reason: 'elicitation'`, the form's `message`, the form in `metadata.lugos.requestedSchema`, and a `responseSchema` describing MCP's `ElicitResult`: `{ action: 'accept', content }`, `{ action: 'decline' }` or `{ action: 'cancel' }`.
- **Conversations.** With `conversations`, a `ConversationStore`, a new run whose `start` returns a `conversationId` loads and extends that conversation; a resume never gets an id and appends to the conversation of the run it resumes. The client's `messages` are never history, and the handler never derives the id from the client's `threadId`.
- **Tool-only answers and held text.** With `endOn`, no `TEXT_MESSAGE_*` event is sent: the end tool's value is `RUN_FINISHED`'s `result`, and a text-only reply ends the stream with `RUN_ERROR` code `tool_call_missing`. The end tool's input still streams as `TOOL_CALL_ARGS` before it is validated: a client renders `RUN_FINISHED.result` or an activity, never those arguments. With held text, a guided or denied reply sends nothing.
- **Activities.** An `activities` function turns events into `ACTIVITY_SNAPSHOT`s, for example A2UI surfaces.
- **What reaches the browser.** Tool results reach the client as they reach the model, and an elicitation's message and form reach it as the tool returned them. Run state, instructions, decision reasons and `run.error` messages never do, and the client's `tools`, `context` and `state` never reach the model.

### `@lugos/a2ui`

Agents show interfaces that a renderer can trust. See the [package README](packages/a2ui/README.md).

- **Closed catalogue.** `readCatalog` reads the application's own A2UI v1.0 catalogue, shipped as JSON and never fetched. A component, property or common type it does not declare is refused.
- **Validation as values.** `checkMessages` returns the errors of a payload, with A2UI codes and JSON Pointer paths, and never throws. It checks the schema and the integrity rules: one root, unique ids, resolved references, everything reachable, no cycle, allowed parents and children.
- **Fail closed.** `a2uiPayload(catalog)` is a tool's output schema: an invalid interface goes back to the model as `output_invalid`, so it can repair it. `a2uiActivity(catalog)` turns only valid surfaces into AG-UI activities.
- **Fixed schema, pure render.** The model fills the application's own blocks; the application's code compiles them into one `createSurface`. The agent never writes code or HTML.

### `@lugos/mcp` and `@lugos/a2a`

*Planned (M6, M7).*

- **`@lugos/mcp`** (M6) is a Model Context Protocol client for the 2026-07-28 specification, built on the official TypeScript client SDK: a server's tools become lugos tools, their annotations become effects, and a server's elicitation goes through an interrupt and a resume. It is a separate optional package, because of its dependency footprint.
- **`@lugos/a2a`** (M7) is an Agent-to-Agent client: a remote agent's task becomes a tool, and `INPUT_REQUIRED` becomes an interrupt.

### `@lugos/testing`

See the [package README](packages/testing/README.md).

- **`fakeModel(script)`** gives deterministic scripted replies, tool calls and usage, and records every request it receives.
- **`recordReplay({ dir, mode, redactHeaders? })`** records real HTTP exchanges once into JSON cassettes, with secrets and the headers you list in `redactHeaders` redacted, then replays them offline. It returns a fetch function and never patches the global one.
- **`denyNetwork()`** (`@lugos/testing/deny-network`) fails the test on any unexpected outbound request.
- **`fixedClock` and `sequentialIds`** make time and ids deterministic.
- **`seededRandom(seed)`** gives a deterministic pseudo-random sequence.
- **`hashEmbedder` and `memoryVectorPort`** are a deterministic embedder and an in-memory vector store, for offline retrieval tests.
- **`memoryConversationStore()`** is an in-memory `ConversationStore`, a test double rather than a storage engine: a durable conversation store is your adapter.
- **Contract suites** (`@lugos/testing/contracts`): `modelPortContract`, `vectorPortContract`, `approvalStoreContract` and `conversationStoreContract` are runner-agnostic cases that every `ModelPort`, `VectorPort`, `ApprovalStore` or `ConversationStore` adapter passes. Since M4, `approvalStoreContract` also checks that a store keeps an elicitation, its `content` and its `action`.

### `@lugos/elysia`

Mounts agents in an Elysia 1.4 application. See the [package README](packages/elysia/README.md).

- **Runs.** `POST <prefix>/agents/:name/runs` is the AG-UI endpoint of each agent, served by `aguiHandler`: a new run, cancelled when the client disconnects, or the resume of an interrupted run when the body carries `resume` entries.
- **Approvals.** `GET <prefix>/approvals` returns the caller's queue. Answers are written only by a resume, after every check: the actor first, then the named requests, then `canAnswer(actor, record, answer)` for each one, which sees the planned answer so an application can allow approving but refuse editing. A run resumes once, and only on its own agent's route.
- **Fail closed.** `actor`, `canAnswer` and `assign` are required with `approvals`, and only `true` from `canAnswer` consents. Without `approvals`, an interrupt that nobody could answer ends the run with `RUN_ERROR` `interrupt_not_recorded`.
- **Elicitations.** When a run interrupts, `actor` resolves the asker from the request whose execution raised the interrupts, and `assign(interrupts, { request, actor })` sees it; an elicitation is assigned to that asker alone. Its resume payload is MCP's `ElicitResult`: `{ action: 'accept', content }`, checked against the form, `{ action: 'decline' }` or `{ action: 'cancel' }`. An invalid payload gets 400 and an answer from anyone but the asker gets 403, both before anything is written.
- **Release.** A claimed run that cannot start (for example, a per-run model with another id) gets 500 and is released: its answers stay written, and the same resume can be sent again.
- **Conversations.** With `conversations`, a `ConversationStore`, a new run whose `start` returns a `conversationId` loads and extends that conversation. Derive the id from the authenticated user and the thread, such as `JSON.stringify([user, body.threadId])`, never from the `threadId` alone, which the client chooses. History reaches the model only from the run and the store, never from the client's `messages`.
- **Until M5.** A run claimed by a process that dies mid-run stays claimed, and a later resume gets 409; resuming it by other means could run its tools twice.
- **No state of its own.** The approval store and the conversation store are the caller's adapters; sessions, rate limiting and body size limits stay in the application.

```ts
import { a2uiActivity, type Catalog } from '@lugos/a2ui'
import type { Agent, ApprovalStore, Clock, ConversationStore } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals } from '@lugos/hitl'
import { Elysia } from 'elysia'

declare const guide: Agent // defined with defineAgent
declare const catalog: Catalog // your closed A2UI catalogue, read with readCatalog
declare const store: ApprovalStore // your approval store adapter
declare const conversations: ConversationStore // your conversation store adapter
declare const clock: Clock
declare function sessionUser(request: Request): string | undefined // your session lookup

const app = new Elysia().use(
  lugos({
    agents: { guide },
    // One AG-UI run is one lugos run: `start` picks its input, here the last user message,
    // and keys the conversation by the session's user and the thread, never the thread alone.
    start: ({ request, body }) => {
      const user = sessionUser(request)
      if (user === undefined) return new Response(null, { status: 401 })
      const last = body.messages.findLast((message) => message.role === 'user')
      return typeof last?.content === 'string'
        ? { input: last.content, conversationId: JSON.stringify([user, body.threadId]) }
        : new Response(null, { status: 400 })
    },
    conversations,
    approvals: {
      desk: createApprovals({ store, clock }),
      actor: (request) => sessionUser(request) ?? new Response(null, { status: 401 }),
      canAnswer: (actor, record) => record.assignees.includes(actor),
      assign: () => ({ assignees: ['editor'], ttlMs: 7 * 86_400_000 }),
    },
    activities: a2uiActivity(catalog),
    prefix: '/ai',
  }),
)
app.listen(3000)
```

## Examples

Each example runs offline in CI, with scripted models.

- [`examples/agent-with-tool`](examples/agent-with-tool): an agent with one tool, on Bun and Node.
- [`examples/golden-set`](examples/golden-set/README.md): a 30-question golden set scored with the deterministic scorers.
- [`examples/reader-conversation`](examples/reader-conversation/README.md): a reader asks questions through the official AG-UI client and gets A2UI answer cards whose citations can only name published passages the run retrieved, under the mandatory filter and the grounding guard. The agent runs in tool-only mode: a run ends only on its `answer` tool, and free text never reaches the client. Follow-ups are answered from a conversation stored on the server under the reader and the thread, and an ambiguous follow-up makes the model `ask` the reader with a form that a resume answers. Its 30-question golden set is read from JSONL, rendered as Markdown reports and checked against thresholds.
- [`examples/summary-to-validate`](examples/summary-to-validate/README.md): publishing a drafted summary needs approval; an editor approves it, edits it or denies it from an A2UI approval surface, possibly after a restart, and the run resumes once.

---

## Non-goals

- A hosted platform, a dashboard service or a proprietary console.
- Default providers, default models or any built-in remote endpoint.
- Owning your data: storage, vectors and queues are ports, and the adapters live in your application.
- Business policies: what is "published", who may approve and how much a user may spend all belong to your domain.

## Requirements

- Bun 1.4+ (primary) or Node 22+ (tested on Node 22, 24 and 26).
- TypeScript 5.x, ESM only.
- Any OpenAI-compatible inference endpoint for the provider package.

## Roadmap

| Milestone | Scope |
|---|---|
| M0 (accepted) | Decisions, repository, CI, licence checks |
| M1 (accepted) | `core`, `testing`, `provider-openai-compatible`, the `agent-with-tool` example |
| M2 (accepted) | `tools`, `rag`, `hitl`, basic scorers, provider authentication modes, the `golden-set` example |
| M3 (accepted) | `ag-ui`, `a2ui`, `elysia`, the grounding guard, the `reader-conversation` and `summary-to-validate` examples |
| M4 (in exit) | Trusted conversation: tool-only answers, held text, a conversation store, elicitation through a resume, `evals`: JSONL datasets, Markdown reports and CI thresholds |
| M5 | Durable runs: a run store with leases and idempotency keys |
| M6 | `mcp` (client of MCP 2026-07-28) and `otel` |
| M7 | An Open Responses provider adapter and an A2A client |
| M8 | API freeze, guides, a standards conformance table, `1.0` |

## Contributing

See [AGENTS.md](AGENTS.md) for the engineering rules that apply to every contributor, human or AI. Contributions are accepted under the project licence, with a `Signed-off-by` line (DCO).

## License

lugos is free software released under the **CeCILL-C Free Software License Agreement, version 1.0** (SPDX: `CECILL-C`). CeCILL-C is a weak-copyleft licence under French law, designed for **libraries and components**. Its boundary is lugos's source code, not the file or the way you link:

- You may use lugos, modified or not, in software under any licence, including proprietary software (Articles 5.3.3 and 6.3). Keep lugos's notices and state, in a text easily accessible from your software's interface (an "About" or "Third-party licences" page, for example), that it uses lugos and that lugos is governed by CeCILL-C (Article 6.4).
- If you distribute a modified lugos, your changes (including new code added into lugos) stay under CeCILL-C: identify and date them, and give access to their source code for as long as you distribute (Articles 5.2, 5.3.2 and 5.3.3). Every copy you distribute comes with the licence text (Articles 5.3.1 and 5.3.2); each npm package already contains `LICENSE` and `LICENSE.fr`.
- CeCILL-C is free software according to the FSF, but it is not OSI-approved and is not compatible with the GNU GPL: a GPL-licensed program cannot incorporate lugos.

The English text is in [LICENSE](LICENSE) and the French text in [LICENSE.fr](LICENSE.fr). Both versions are equally authoritative (Article 11.5). The agreement is governed by French law, and disputes go to the Paris courts (Article 13).

This summary is not legal advice: the licence text prevails.
