# lugos

**A small, free-software TypeScript SDK for building AI agents you can trust in production.**

`lugos` is named after *Lugus* (*Lugos*), the Gaulish god of all crafts and skills; the name also echoes the Greek *logos*, word and reason. It weaves models, tools, retrieval, human review and user interfaces into agents that are **predictable, testable and cheap to run**. It is built for Bun and Web-standard runtimes and works with any OpenAI-compatible inference API.

> **Status: pre-alpha, not published.** Milestones M0 and M1 are accepted, and M2 is awaiting acceptance. `@lugos/core`, `@lugos/testing`, `@lugos/provider-openai-compatible`, `@lugos/tools`, `@lugos/rag`, `@lugos/hitl` and the first part of `@lugos/evals` exist in this repository, and their sections below describe the shipped API. Every other package, and anything marked *Planned*, describes the intended design. Names and signatures may change before `1.0`.

**Vendor-neutral, no premium tier.** lugos has a single edition, released in full as free software: no paid tier, no hosted service it depends on, no toll on usage. It favours no vendor: every model, store and service is an adapter that your application constructs and passes in, and any endpoint that speaks the OpenAI-compatible wire format works the same way.

---

## Why lugos

- **Free software, all the way down.** Every package is released under the [CeCILL-C](#license) license. There is no "enterprise" edition, no feature locked behind a hosted service and no licence key.
- **Zero telemetry and no implicit network calls.** lugos never sends anything anywhere on its own. Every outbound request goes through an adapter that *you* construct and pass in. There is no default model and no string that silently resolves to a remote gateway.
- **Bun-first, Web-standard.** The core uses only Web-standard APIs such as `AbortSignal`, `TextEncoder` and `crypto.randomUUID`, with no `node:*` imports. It is tested on Bun and Node.
- **Ports and adapters.** The core only knows interfaces: `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `VectorPort`, `ApprovalStore`, `Clock` and `IdGen` today, and more ports, such as a workflow `Store`, with the packages that need them. Your domain stays yours: lugos provides mechanisms, never business policies.
- **Small core, optional packages.** There is no central god-object. You install only what you use, and each package is independent.
- **Events first.** Every run is a typed stream of events. The final result is derived from the stream, so streaming UIs, logs and tests all see the same thing.
- **Deterministic by design.** Clock, ids and model are injectable. Record-and-replay cassettes and a scripted fake model make the whole test suite run offline.
- **Budgets are first-class.** Every run has hard limits on steps, tokens and money, priced from your own price table, and stops with an explicit reason when one is reached.

---

## Packages

| Package | Purpose | Status |
|---|---|---|
| [`@lugos/core`](#lugos-core) | Agents, the tool loop, budgets, cancellation, middleware decisions, the event stream | M1 |
| [`@lugos/provider-openai-compatible`](#lugos-provider-openai-compatible) | Chat, embeddings and audio transcription against any OpenAI-compatible endpoint | M1 |
| [`@lugos/tools`](#lugos-tools) | Typed tool definitions, input and output validation, effects, timeouts, result size caps | M2 |
| [`@lugos/rag`](#lugos-rag) | Markdown chunking, idempotent indexing, retrieval with mandatory filters, citations and abstention | M2 |
| [`@lugos/hitl`](#lugos-hitl) | Persisted approval requests, review queues, expiry, runs resumed once after a restart | M2 |
| [`@lugos/guardrails`](#lugos-guardrails) | Input, output and abstention guards; bounded retries; tripwires | planned (M4) |
| [`@lugos/workflow`](#lugos-workflow) | Durable typed step graphs with suspend/resume and crash recovery | planned (M5) |
| [`@lugos/memory`](#lugos-memory) | Threads, sliding windows and summaries, schema-based working memory, semantic recall | planned (M5) |
| [`@lugos/multi-agent`](#lugos-multi-agent) | Agents as tools, hand-offs, bounded swarms, role-based teams | planned (M6) |
| [`@lugos/evals`](#lugos-evals) | Deterministic scorers and golden-set reports (M2); LLM judges, versioned datasets, Markdown reports, CI thresholds | M2, rest planned (M4) |
| [`@lugos/optimize`](#lugos-optimize) | Offline optimisation of an agent's harness against golden datasets, with human adoption | planned (M7) |
| [`@lugos/otel`](#lugos-otel) | Opt-in OpenTelemetry instrumentation following the `gen_ai.*` conventions | planned (M6) |
| [`@lugos/protocols`](#lugos-protocols) | AG-UI streaming, A2UI generated interfaces, MCP client/server, A2A | planned (M3, M6) |
| [`@lugos/testing`](#lugos-testing) | Fake models, record and replay, network denial, fixed clock and ids, seeded randomness, an offline embedder and vector store, contract suites | M1, M2 |
| [`@lugos/elysia`](#lugos-elysia) | An Elysia plugin exposing runs, resumption and approvals over HTTP and SSE | planned (M3) |

```text
core  <- provider-openai-compatible
core  <- tools
core  <- guardrails, hitl, memory, rag, evals, otel, testing
core  <- workflow <- multi-agent
evals <- optimize
core  <- protocols/{ag-ui, a2ui, mcp, a2a}
core + protocols/ag-ui + hitl <- elysia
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
  budget: { maxSteps: 6, maxOutputTokens: 800, maxCost: { amount: 0.02, currency: 'EUR' } },
  // Your own prices per million tokens, keyed by model id (example amounts). lugos ships none.
  prices: { 'my-provider:my-model': { currency: 'EUR', inputPerMillion: 0.15, outputPerMillion: 0.35 } },
})

const run = guide.run('What can I see in Paris on Saturday afternoon?', { context: services })
for await (const event of run) {
  if (event.type === 'text.delta') console.log(event.delta)
}
const { output, usage, cost, stopReason } = await run.result
console.log(output, usage, cost, stopReason)
```

---

## Features

### `@lugos/core`

The run loop: the model decides, tools act, middleware governs. See the [package README](packages/core/README.md) for the full API.

- **`defineAgent`.** Name, static instructions, model, tools, middleware, optional typed output, budget, price table, and injectable `clock` and `ids`. It validates the configuration and performs no I/O.
- **Model-driven tool loop.** The model chooses tools. The tool calls of one reply run concurrently (`maxParallelTools`, default 4), and their results go back to the model in call order until it answers or a limit is reached. An unknown tool, invalid input, a thrown error or a denial goes back to the model as a coded tool error `{ code, message }` (`unknown_tool`, `input_invalid`, `tool_failed`, `denied`, and `output_invalid` or `tool_timeout` from `@lugos/tools`); a tool can return one itself with `toolError(code, message)`.
- **Tools receive the caller's context.** `agent.run(input, { context, signal, model? })` passes `context` to every tool as `ctx: { context, signal, step, callId }` and to every hook. There is no service locator: your services travel in `context`. `model` replaces the agent's model for one run, with the same `id`, for example to use the end user's own key.
- **Budgets with prices.** `maxSteps`, `maxInputTokens`, `maxOutputTokens` and `maxCost`, with a price table keyed by model id. Before each model call, the request's `maxOutputTokens` is capped so that the worst case fits what remains; a model call that reports no usage is charged at its worst case and marked `estimated`, and a model call that was never sent (`requestSent: false`) is not charged. A run always ends with an explicit `stopReason`: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`.
- **Middleware decisions.** Hooks before and after every model call and every tool call. Each hook receives a `StepContext` and returns a `Decision`:
  - `proceed` lets the step run;
  - `deny` stops the step with a reason;
  - `guide` sends feedback to the model so it reconsiders;
  - `interrupt` pauses the run for a human (from `beforeModel` and `beforeTool`).
- **Interrupt and resume.** A tool call with `needsApproval`, or an `interrupt` decision, ends the run with `interrupted` and a versioned, JSON-safe `SerializedRunState`. `agent.run(undefined, { resume: state, approvals })` **resumes it later, in another process**, with the same `runId`, and the budget still holds across the pause. An approved answer may carry an edited input; a denied one may carry a reason, which goes back to the model. `@lugos/hitl` persists the requests in between.
- **Structured output.** With an `output` schema (a Standard Schema that also provides its JSON Schema, or a JSON Schema plus a Standard Schema validator), the model is asked for JSON and the run's `output` is the validated, typed value.
- **Cancellation** through `AbortSignal`: the signal travels in every model request and tool context, and the run ends at once with `aborted`.
- **Typed event stream** (`AgentEvent`), with 11 event types: `run.started`, `step.started`, `text.delta`, `object.delta` (declared, not emitted yet), `tool.call`, `tool.result`, `decision`, `interrupt`, `usage`, `run.finished` and `run.error`. `run.result` is folded from the same events.

```ts
import type { AssistantMessage, Message, ModelRequest, ModelStreamPart, ToolCall, ToolResult } from '@lugos/core'

export interface ModelPort {
  readonly id: string // 'provider:model', the key of the price table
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

export type StepContext<Context = unknown> = { runId: string; step: number; messages: readonly Message[]; context: Context }
```

### `@lugos/provider-openai-compatible`

One adapter for any OpenAI-compatible inference API, whether hosted in the EU or self-hosted. See the [package README](packages/provider-openai-compatible/README.md).

- **Chat completions** with SSE streaming, tool calls and JSON-schema structured output.
- **Embeddings** in batches, returned in input order.
- **Audio transcription** (`/audio/transcriptions`, multipart upload), for dictation and voice input.
- **Resilience.** Retries with exponential backoff and jitter, `Retry-After` support, and cancellation through the request's signal.
- **Usage reporting.** Reported tokens are mapped to `Usage`; the core turns them into money with your price table.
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
```

### `@lugos/tools`

Tools are typed, bounded and honest about what they do. See the [package README](packages/tools/README.md).

- **`defineTool`** returns a plain core `Tool`, so any agent accepts it.
- **Schemas.** The input is a Standard Schema that also implements Standard JSON Schema (for example `zod` 4), or a JSON Schema plus a Standard Schema validator. The model sees its draft 2020-12 JSON Schema, the input is validated before `execute` runs, and `execute` receives it typed. An optional `output` schema validates the result: a refused value goes back as `output_invalid` and the run continues.
- **Declared effect.** Each tool declares `effect: 'read' | 'write' | 'external'`; `needsApproval` is a boolean or a predicate on the input.
- **Limits.** `timeoutMs` aborts the tool's signal and returns `tool_timeout`, even if `execute` ignores the signal; the timeout signal is injectable for tests. `maxResultBytes` replaces an oversized result with `{ truncated: true, originalBytes, preview }`, valid JSON that never splits a character.

### `@lugos/rag`

Retrieval that can't be talked out of its boundaries. See the [package README](packages/rag/README.md).

- **Mandatory filters.** A retriever's mandatory filter, such as `[{ status: 'published' }]` or a function of the run's `context`, always comes first; caller and model clauses are added after it and can never replace it. Every hit is checked again, so even a vector store that ignores filters cannot leak a passage. An empty mandatory filter throws.
- **Citations and abstention.** Every passage carries `id`, `documentId`, `content`, `similarity` and the `source` metadata you choose to expose. Below `minSimilarity`, which you calibrate for your embedding model, the result is `{ abstain: true, passages: [] }`.
- **`retrievalTool(retriever)`** exposes the retriever to an agent as a `read` tool, named `search` by default.
- **Markdown chunking.** `chunkMarkdown` cuts on headings, paragraphs, lines and words, with size and overlap, never splits fenced code, and records each chunk's heading path. It is deterministic.
- **Idempotent indexing.** `indexDocuments` re-embeds a document only when its fingerprint changes (its normalized text, metadata, chunk options and embedding model id) and replaces it atomically.
- **Vector-store agnostic** through the core's `VectorPort`; `vectorPortContract` from `@lugos/testing/contracts` checks your adapter.

### `@lugos/hitl`

Humans stay in charge of what matters. See the [package README](packages/hitl/README.md).

- **Approval desk.** `createApprovals({ store, clock })` records the approval requests of an interrupted run with assignees and a time to live, answers them, lists each assignee's queue and returns the options to resume the run.
- **Statuses.** A request moves from `pending` to exactly one of `approved`, `edited` (approved with a new input), `denied` or `expired`. The actor and time of each answer are recorded; repeating the same answer is harmless, and a different one is a conflict.
- **Expiry needs no timer.** A pending request past its `expiresAt` reads as `expired` and resumes as denied.
- **Survives a restart, resumes once.** Storage is any `ApprovalStore` adapter. The bundled `memoryApprovalStore` serializes with `toJSON()` and comes back with `memoryApprovalStore.fromJSON(json)`, so an approval given after a restart resumes the run with its original `runId`. Resuming claims the run by compare-and-set, so an approved tool never runs twice.
- *Planned (M5):* suspended workflows get their own port.

### `@lugos/guardrails`

*Planned (M4).*

- **Input guards**: length, prompt-injection rules or classifiers, personal-data detection.
- **Output guards**: schema validity, closed UI catalogues, mandatory citations.
- **Abstention**: `abstainUnless(predicate, message)` returns a clear "I don't know" rather than an invention.
- **Failure handling.** Bounded corrective retries (`maxRetries`), or tripwires that stop the run immediately.

### `@lugos/workflow`

*Planned (M5).*

Durable, typed processes for anything longer than one conversation.

- **Typed steps** composed with `then`, `branch`, `parallel` and `foreach`.
- **Suspend/resume.** Steps that suspend have their own suspend and resume schemas, which makes them ideal for an editor's review.
- **Durability.** A snapshot is saved at every transition, through a `Store` port with optimistic concurrency. Per-step idempotency keys allow recovery after a crash without double execution.

```ts
const scout = workflow({ id: 'topic-scout', input: z.object({ day: z.string() }), store })
  .then(fetchFeeds)
  .parallel([scoreFeeds, scoreAgenda])
  .then(proposeTopics)
  .then(step({ id: 'editor-review', suspend: Proposal, resume: Choice }))

const run = await scout.start({ day: '2026-11-30' })
await scout.resume(run.id, 'editor-review', { kept: ['t1'] })
```

### `@lugos/memory`

*Planned (M5).*

- **Threads** scoped by resource and thread.
- **Context management.** A sliding window, with summarisation of older turns.
- **Working memory.** A small, schema-validated profile that the agent maintains explicitly.
- **Semantic recall** of past messages through `VectorPort`, with `topK`, surrounding range and scope.
- **Opt-in and visible.** Memory is a middleware (`memoryMiddleware`). Nothing is remembered unless you plug it in.

### `@lugos/multi-agent`

*Planned (M6).*

- **`asTool(agent)`** lets one agent call another as a tool. It is the simplest and preferred pattern.
- **`handoff(agent)`** transfers the conversation to a specialist.
- **`swarm`** runs agents that pass control among themselves, with a bounded number of hand-offs.
- **`team`** runs role-based agents with goals, in a sequential or a manager-led process. It is built on `workflow`, so it is durable and resumable.

### `@lugos/evals`

Measure an agent offline. See the [package README](packages/evals/README.md).

- **Deterministic scorers:** `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, `schemaValid` and `costUnder`, plus `defineScorer` for your own. A scorer reads a run's events and `RunResult` and returns a score in [0, 1].
- **Unscorable cases** are reported as *not scored*, never silently as zero.
- **`runGoldenSet({ cases, run, scorers })`** runs the cases one after another and returns a JSON report with, per scorer, the mean over scored cases and the scored and not-scored counts. A deterministic run gives the same report every time.
- **Example.** [`examples/golden-set`](examples/golden-set/README.md) runs a 30-question golden set offline, with a scripted model and a deterministic embedder.
- *Planned (M4):* LLM judges such as `faithfulnessJudge`, `toolCallAccuracy`, versioned JSONL datasets, Markdown reports and CI thresholds.

### `@lugos/optimize`

*Planned (M7).*

Agents improve offline, and humans decide what ships.

- **What gets optimised.** The **harness specification** of an agent: system prompt, tool guidance, guards and examples. Model weights are never touched.
- **Search loop.** Candidate variants are generated, tried on a training split and the best changes are combined. Gains are measured on a **separate validation split**.
- **Accounting.** Every model call made during optimisation is recorded, with a hard cost limit.
- **Human adoption.** The output is a versioned candidate with a readable diff and an evaluation report. It is adopted only after human review.

### `@lugos/otel`

*Planned (M6).*

- **Opt-in tracing** with the OpenTelemetry `gen_ai.*` semantic conventions.
- **No bundled exporter.** You pass your own tracer. Message content is **not recorded** unless you enable it explicitly.

### `@lugos/protocols`

*Planned (M3 and M6).*

- **`ag-ui`** turns any run's event stream into AG-UI events, with an SSE encoder for chat front-ends.
- **`a2ui`** lets agents compose interfaces from a **closed component catalogue** (A2UI). The agent selects components and data; it never emits code or HTML.
- **`mcp`** provides a Model Context Protocol client, to use external tools, and server, to expose your tools. It is a separate optional package, because of its dependency footprint.
- **`a2a`** provides Agent-to-Agent protocol interoperability.

### `@lugos/testing`

See the [package README](packages/testing/README.md).

- **`fakeModel(script)`** gives deterministic scripted replies, tool calls and usage, and records every request it receives.
- **`recordReplay({ dir, mode, redactHeaders? })`** records real HTTP exchanges once into JSON cassettes, with secrets and the headers you list in `redactHeaders` redacted, then replays them offline. It returns a fetch function and never patches the global one.
- **`denyNetwork()`** (`@lugos/testing/deny-network`) fails the test on any unexpected outbound request.
- **`fixedClock` and `sequentialIds`** make time and ids deterministic.
- **`seededRandom(seed)`** gives a deterministic pseudo-random sequence.
- **`hashEmbedder` and `memoryVectorPort`** are a deterministic embedder and an in-memory vector store, for offline retrieval tests.
- **Contract suites** (`@lugos/testing/contracts`): `modelPortContract`, `vectorPortContract` and `approvalStoreContract` are runner-agnostic cases that every `ModelPort`, `VectorPort` or `ApprovalStore` adapter passes.

### `@lugos/elysia`

*Planned (M3).*

- **Runs.** `POST /runs` streams AG-UI events over SSE and cancels the run when the client disconnects.
- **Resumption.** `POST /runs/:id/resume` resumes an interrupted run.
- **Approvals.** `GET` and `POST` on `/approvals` serve the review queue.
- **Mandatory auth hook.** The application supplies the actor, and rate limiting stays in the application.

```ts
app.use(lugos({ agents: { guide }, approvals, auth: (ctx) => ctx.session?.actor ?? null }))
```

---

## Non-goals

- A hosted platform, a dashboard service or a proprietary console.
- Default providers, default models or any built-in remote endpoint.
- Owning your data: storage, vectors and queues are ports, and the adapters live in your application.
- Business policies: what is "published", who may approve and how much a user may spend all belong to your domain.

## Requirements

- Bun 1.4+ (primary) or Node 22+.
- TypeScript 5.x, ESM only.
- Any OpenAI-compatible inference endpoint for the provider package.

## Roadmap

| Milestone | Scope |
|---|---|
| M0 (accepted) | Decisions, repository, CI, licence checks |
| M1 (accepted) | `core`, `testing`, `provider-openai-compatible`, the `agent-with-tool` example |
| M2 (in exit) | `tools`, `rag`, `hitl`, basic scorers, provider authentication modes, the `golden-set` example |
| M3 | `elysia`, `protocols/ag-ui`, `protocols/a2ui`, end-to-end examples |
| M4 | `evals` complete, `guardrails` |
| M5 | `workflow`, `memory` |
| M6 | `multi-agent`, `protocols/mcp`, `protocols/a2a`, `otel` |
| M7 | `optimize` |
| M8 | API freeze, guides, `1.0` |

## Contributing

See [AGENTS.md](AGENTS.md) for the engineering rules that apply to every contributor, human or AI. Contributions are accepted under the project licence, with a `Signed-off-by` line (DCO).

## License

lugos is free software released under the **CeCILL-C Free Software License Agreement, version 1.0** (SPDX: `CECILL-C`). CeCILL-C is designed for **libraries and components**:

- You may use lugos in software distributed under any licence, including proprietary software.
- Modifications to lugos's own files must be released under CeCILL-C.

The English text is in [LICENSE](LICENSE) and the French text in [LICENSE.fr](LICENSE.fr). Both versions are equally authentic. The agreement is governed by French law.
