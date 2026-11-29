# lugos

**A small, free-software TypeScript SDK for building AI agents you can trust in production.**

`lugos` is named after *Lugus* (*Lugos*), the Gaulish god of all crafts and skills; the name also echoes the Greek *logos*, word and reason. It weaves models, tools, retrieval, human review and user interfaces into agents that are **predictable, testable and cheap to run**. It is built for Bun and Web-standard runtimes and works with any OpenAI-compatible inference API.

> **Status: pre-alpha, not published.** Milestone M1 is in progress: `@lugos/core`, `@lugos/testing` and `@lugos/provider-openai-compatible` exist in this repository and their sections below describe the shipped API. Every other package is **planned**, and its section describes the intended design. Names and signatures may change before `1.0`.

**Vendor-neutral, no premium tier.** lugos has a single edition, released in full as free software: no paid tier, no hosted service it depends on, no toll on usage. It favours no vendor: every model, store and service is an adapter that your application constructs and passes in, and any endpoint that speaks the OpenAI-compatible wire format works the same way.

---

## Why lugos

- **Free software, all the way down.** Every package is released under the [CeCILL-C](#license) license. There is no "enterprise" edition, no feature locked behind a hosted service and no licence key.
- **Zero telemetry and no implicit network calls.** lugos never sends anything anywhere on its own. Every outbound request goes through an adapter that *you* construct and pass in. There is no default model and no string that silently resolves to a remote gateway.
- **Bun-first, Web-standard.** The core uses only Web-standard APIs such as `AbortSignal`, `TextEncoder` and `crypto.randomUUID`, with no `node:*` imports. It is tested on Bun and Node.
- **Ports and adapters.** The core only knows interfaces: `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock` and `IdGen` today, and storage ports such as `Store`, `VectorPort` and `ApprovalStore` with the packages that need them. Your domain stays yours: lugos provides mechanisms, never business policies.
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
| [`@lugos/tools`](#lugos-tools) | Typed tool definitions, validation, effects, timeouts, approval flags | planned (M2) |
| [`@lugos/rag`](#lugos-rag) | Chunking, idempotent indexing, retrieval with mandatory filters, citations and abstention | planned (M2) |
| [`@lugos/hitl`](#lugos-hitl) | Persisted human approvals, review queues, resumable runs, audit trail | planned (M2) |
| [`@lugos/guardrails`](#lugos-guardrails) | Input, output and abstention guards; bounded retries; tripwires | planned (M4) |
| [`@lugos/workflow`](#lugos-workflow) | Durable typed step graphs with suspend/resume and crash recovery | planned (M5) |
| [`@lugos/memory`](#lugos-memory) | Threads, sliding windows and summaries, schema-based working memory, semantic recall | planned (M5) |
| [`@lugos/multi-agent`](#lugos-multi-agent) | Agents as tools, hand-offs, bounded swarms, role-based teams | planned (M6) |
| [`@lugos/evals`](#lugos-evals) | Scorers, versioned golden datasets, reproducible reports, CI thresholds | planned (M4) |
| [`@lugos/optimize`](#lugos-optimize) | Offline optimisation of an agent's harness against golden datasets, with human adoption | planned (M7) |
| [`@lugos/otel`](#lugos-otel) | Opt-in OpenTelemetry instrumentation following the `gen_ai.*` conventions | planned (M6) |
| [`@lugos/protocols`](#lugos-protocols) | AG-UI streaming, A2UI generated interfaces, MCP client/server, A2A | planned (M3, M6) |
| [`@lugos/testing`](#lugos-testing) | Fake models, record and replay, network denial, fixed clock and ids | M1 |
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

`defineTool` is planned for `@lugos/tools` (M2); today a tool is a plain `Tool` object with a JSON Schema, as in [`examples/agent-with-tool`](examples/agent-with-tool/agent.ts).

```ts
import { defineAgent } from '@lugos/core'
import { openAICompatible } from '@lugos/provider-openai-compatible'
import { defineTool } from '@lugos/tools' // planned (M2)
import { z } from 'zod'

const scaleway = openAICompatible({
  name: 'scaleway',
  baseURL: 'https://api.scaleway.ai/v1',
  apiKey: () => readSecret('SCALEWAY_API_KEY'), // read at every request, never stored
})

const findEvents = defineTool({
  name: 'find_events',
  description: 'List published cultural events in a city for a given date.',
  input: z.object({ city: z.string(), date: z.string() }),
  effect: 'read',
  execute: async ({ city, date }, { context }) => context.events.search({ city, date }), // your own service
})

const guide = defineAgent({
  name: 'guide',
  instructions: 'Answer only from the tools. If nothing relevant is found, say so.',
  model: scaleway.chat('mistral-small-3.2-24b-instruct-2506'),
  tools: [findEvents],
  budget: { maxSteps: 6, maxOutputTokens: 800, maxCost: { amount: 0.02, currency: 'EUR' } },
  // Your own prices per million tokens, keyed by model id (example amounts). lugos ships none.
  prices: {
    'scaleway:mistral-small-3.2-24b-instruct-2506': { currency: 'EUR', inputPerMillion: 0.15, outputPerMillion: 0.35 },
  },
})

const run = guide.run('What can I see in Paris on Saturday afternoon?', { context: { events: catalogue } })
for await (const event of run) {
  if (event.type === 'text.delta') process.stdout.write(event.delta)
}
const { output, usage, cost, stopReason } = await run.result
```

---

## Features

### `@lugos/core`

The run loop: the model decides, tools act, middleware governs. See the [package README](packages/core/README.md) for the full API.

- **`defineAgent`.** Name, static instructions, model, tools, middleware, optional typed output, budget, price table, and injectable `clock` and `ids`. It validates the configuration and performs no I/O.
- **Model-driven tool loop.** The model chooses tools. The tool calls of one reply run concurrently (`maxParallelTools`, default 4), and their results go back to the model in call order until it answers or a limit is reached. An unknown tool, invalid input or a thrown error goes back to the model as an error tool result.
- **Tools receive the caller's context.** `agent.run(input, { context, signal })` passes `context` to every tool as `ctx: { context, signal, step, callId }` and to every hook. There is no service locator: your services travel in `context`.
- **Budgets with prices.** `maxSteps`, `maxInputTokens`, `maxOutputTokens` and `maxCost`, with a price table keyed by model id. Before each model call, the request's `maxOutputTokens` is capped so that the worst case fits what remains; a model call that reports no usage is charged at its worst case and marked `estimated`. A run always ends with an explicit `stopReason`: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`.
- **Middleware decisions.** Hooks before and after every model call and every tool call. Each hook receives a `StepContext` and returns a `Decision`:
  - `proceed` lets the step run;
  - `deny` stops the step with a reason;
  - `guide` sends feedback to the model so it reconsiders;
  - `interrupt` pauses the run for a human (from `beforeModel` and `beforeTool`).
- **Interrupt and resume.** A tool call with `needsApproval`, or an `interrupt` decision, ends the run with `interrupted` and a versioned, JSON-safe `SerializedRunState`. `agent.run(undefined, { resume: state, approvals })` **resumes it later, in another process**, with the same `runId`, and the budget still holds across the pause.
- **Structured output.** With an `output` schema (a Standard Schema that also provides its JSON Schema, or a JSON Schema plus a Standard Schema validator), the model is asked for JSON and the run's `output` is the validated, typed value.
- **Cancellation** through `AbortSignal`: the signal travels in every model request and tool context, and the run ends at once with `aborted`.
- **Typed event stream** (`AgentEvent`), with 11 event types: `run.started`, `step.started`, `text.delta`, `object.delta` (declared, not emitted yet), `tool.call`, `tool.result`, `decision`, `interrupt`, `usage`, `run.finished` and `run.error`. `run.result` is folded from the same events.

```ts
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
- **Bring your own `fetch`**, for proxies, tests or edge runtimes. No default URL, model or key: the key is read through your callback at every request.

```ts
const scaleway = openAICompatible({ name: 'scaleway', baseURL, apiKey: () => readSecret('KEY') })
scaleway.chat('model-id')                // ModelPort, id 'scaleway:model-id'
scaleway.embedding('embedding-model')    // embed({ values, dimensions?, signal }) => { embeddings, usage? }
scaleway.transcription('whisper-model')  // transcribe({ audio, mediaType, language?, signal }) => { text, segments, language? }
```

### `@lugos/tools`

*Planned (M2).*

Tools are typed, bounded and honest about what they do.

- **Schemas.** Input and output are defined with Standard Schema, converted to JSON Schema for the model and validated before execution.
- **Declared effect.** Each tool declares `effect: 'read' | 'write' | 'external'`. Policies, such as approval or denial in public contexts, can key on it.
- **Approval.** `needsApproval` is a boolean or a predicate on the arguments.
- **Limits.** Each tool has a timeout and a cap on result size (`maxResultBytes`), with safe truncation.

### `@lugos/rag`

*Planned (M2).*

Retrieval that can't be talked out of its boundaries.

- **Chunking.** Recursive or Markdown-aware, with size and overlap.
- **Idempotent indexing.** Content hashes avoid re-embedding unchanged documents.
- **Mandatory filters.** A filter such as `{ status: 'published' }` is always combined with AND. Neither the model nor the caller can override it.
- **Citations and abstention.** Every hit carries its source. Below a score threshold, the retriever returns `abstain: true` instead of weak context.
- **`retrievalTool(retriever)`** exposes the retriever to an agent as a ready-made tool.
- **Vector-store agnostic** through `VectorPort`. A PostgreSQL/pgvector adapter fits in a few dozen lines on your side.

### `@lugos/hitl`

*Planned (M2).*

Humans stay in charge of what matters.

- **Persisted approval requests**, with the states `pending`, `approved`, `rejected`, `edited` and `expired`, plus assignees and expiry.
- **Resume after a decision.** Approval works for an interrupted agent run or a suspended workflow, even after a restart.
- **Review queues outside chat.** For example, "generated summaries waiting for the editor's validation".
- **Audit trail** of who decided what, and when.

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

*Planned (M4).*

- **`defineScorer`** works with code or with an LLM as a judge.
- **Datasets.** Versioned JSONL golden datasets, reproducible runs (fixed seed, pinned model) and reports in JSON and Markdown.
- **Built-in scorers:** `schemaValid`, `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, `faithfulnessJudge`, `toolCallAccuracy` and `costUnder`.
- **Unscorable cases** are reported as *not scored*, never silently as zero.
- **CI thresholds**, so that a quality regression fails the build.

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
- **`recordReplay({ dir, mode })`** records real HTTP exchanges once into JSON cassettes, with secrets redacted, then replays them offline. It returns a fetch function and never patches the global one.
- **`denyNetwork()`** (`@lugos/testing/deny-network`) fails the test on any unexpected outbound request.
- **`fixedClock` and `sequentialIds`** make time and ids deterministic.
- **`modelPortContract`** (`@lugos/testing/contracts`) is the runner-agnostic contract suite that every `ModelPort` adapter passes.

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
| M0 | Decisions, repository, CI, licence checks |
| M1 (in progress) | `core`, `testing`, `provider-openai-compatible`, the `agent-with-tool` example |
| M2 | `tools`, `rag`, `hitl`, basic scorers |
| M3 | `elysia`, `protocols/ag-ui`, `protocols/a2ui`, end-to-end examples |
| M4 | `evals`, `guardrails` |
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
