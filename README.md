# lugos

**A small, fully open-source TypeScript SDK for building AI agents you can trust in production.**

`lugos` is named after *Lugus* (*Lugos*), the Gaulish god of all crafts and skills; the name also echoes the Greek *logos*, word and reason. It weaves models, tools, retrieval, human review and user interfaces into agents that are **predictable, testable and cheap to run**. It is built for Bun and Web-standard runtimes and works with any OpenAI-compatible inference API.

> **Status: design stage (pre-alpha).** This README describes the intended feature set and API shape. No package is published yet; names and signatures may change before `1.0`.

---

## Why lugos

- **Free software, all the way down.** Every package is released under the [CeCILL-C](#license) license. There is no "enterprise" edition, no feature locked behind a hosted service and no licence key.
- **Zero telemetry and no implicit network calls.** lugos never sends anything anywhere on its own. Every outbound request goes through an adapter that *you* construct and pass in. There is no default model and no string that silently resolves to a remote gateway.
- **Bun-first, Web-standard.** The core uses only `fetch`, `ReadableStream`, `AbortSignal`, `TextDecoder` and `crypto.subtle`, with no `node:*` imports. It is tested on Bun and Node.
- **Ports and adapters.** The core only knows interfaces (`ModelPort`, `Store`, `VectorPort`, `ApprovalStore`, `Clock`, `IdGen`). Your domain stays yours: lugos provides mechanisms, never business policies.
- **Small core, optional packages.** There is no central god-object. You install only what you use, and each package is independent.
- **Events first.** Every run is a typed stream of events. The final result is derived from the stream, so streaming UIs, logs and tests all see the same thing.
- **Deterministic by design.** Clock, ids and model are injectable. Record-and-replay cassettes and a scripted fake model make the whole test suite run offline.
- **Budgets are first-class.** Every run has hard limits on steps, tokens and money, and stops with an explicit reason when one is reached.

---

## Packages

| Package | Purpose |
|---|---|
| [`@lugos/core`](#lugos-core) | Agents, the tool loop, budgets, cancellation, middleware decisions, the event stream |
| [`@lugos/provider-openai-compatible`](#lugos-provider-openai-compatible) | Chat, embeddings and audio transcription against any OpenAI-compatible endpoint |
| [`@lugos/tools`](#lugos-tools) | Typed tool definitions, validation, effects, timeouts, approval flags |
| [`@lugos/rag`](#lugos-rag) | Chunking, idempotent indexing, retrieval with mandatory filters, citations and abstention |
| [`@lugos/hitl`](#lugos-hitl) | Persisted human approvals, review queues, resumable runs, audit trail |
| [`@lugos/guardrails`](#lugos-guardrails) | Input, output and abstention guards; bounded retries; tripwires |
| [`@lugos/workflow`](#lugos-workflow) | Durable typed step graphs with suspend/resume and crash recovery |
| [`@lugos/memory`](#lugos-memory) | Threads, sliding windows and summaries, schema-based working memory, semantic recall |
| [`@lugos/multi-agent`](#lugos-multi-agent) | Agents as tools, hand-offs, bounded swarms, role-based teams |
| [`@lugos/evals`](#lugos-evals) | Scorers, versioned golden datasets, reproducible reports, CI thresholds |
| [`@lugos/optimize`](#lugos-optimize) | Offline optimisation of an agent's harness against golden datasets, with human adoption |
| [`@lugos/otel`](#lugos-otel) | Opt-in OpenTelemetry instrumentation following the `gen_ai.*` conventions |
| [`@lugos/protocols`](#lugos-protocols) | AG-UI streaming, A2UI generated interfaces, MCP client/server, A2A |
| [`@lugos/testing`](#lugos-testing) | Fake models, record and replay, network denial, fixed clock and ids |
| [`@lugos/elysia`](#lugos-elysia) | An Elysia plugin exposing runs, resumption and approvals over HTTP and SSE |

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
import { defineAgent } from '@lugos/core'
import { openAICompatible } from '@lugos/provider-openai-compatible'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

const provider = openAICompatible({
  baseURL: 'https://api.scaleway.ai/v1',
  apiKey: () => process.env.INFERENCE_API_KEY!,
})

const findEvents = defineTool({
  name: 'find_events',
  description: 'List published cultural events in a city for a given date.',
  input: z.object({ city: z.string(), date: z.string() }),
  effect: 'read',
  execute: async ({ city, date }, ctx) => ctx.services.events.search({ city, date }),
})

const guide = defineAgent({
  name: 'guide',
  instructions: 'Answer only from the tools. If nothing relevant is found, say so.',
  model: provider.chat('mistral-small-3.2-24b-instruct-2506'),
  tools: [findEvents],
  budget: { maxSteps: 6, maxOutputTokens: 800, maxCost: { amount: 0.02, currency: 'EUR' } },
})

const run = guide.run('What can I see in Paris on Saturday afternoon?')
for await (const event of run) {
  if (event.type === 'text.delta') process.stdout.write(event.delta)
}
const { output, usage, stopReason } = await run.result
```

---

## Features

### `@lugos/core`

The run loop: the model decides, tools act, middleware governs.

- **`defineAgent`.** Name, instructions (static or computed from the run context), model, tools, middleware, optional typed output (any [Standard Schema](https://standardschema.dev) validator), budget and price table.
- **Model-driven tool loop.** The model chooses tools, and calls run in parallel when they are independent. Results are fed back until the model answers or a limit is reached.
- **Budgets.** `maxSteps`, `maxInputTokens`, `maxOutputTokens` and `maxCost` (with a price table per model). A run always ends with an explicit `stopReason`: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`.
- **Middleware decisions.** Hooks before and after every model call and every tool call. Each hook returns a `Decision`:
  - `proceed` lets the step run;
  - `deny` stops the step with a reason;
  - `guide` sends feedback to the model so it reconsiders;
  - `interrupt` pauses the run for a human.
- **Serializable run state.** An interrupted run is serialized and can be **resumed later, in another process**.
- **Cancellation** everywhere through `AbortSignal`.
- **Typed event stream** (`AgentEvent`): `run.started`, `text.delta`, `tool.call`, `tool.result`, `interrupt`, `usage`, `run.finished`, `run.error`.

```ts
export interface ModelPort {
  readonly id: string
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelChunk>
}

export type Decision =
  | { kind: 'proceed' }
  | { kind: 'deny'; reason: string }
  | { kind: 'guide'; feedback: string }
  | { kind: 'interrupt'; request: ApprovalRequest }

export interface Middleware {
  beforeModel?(ctx: TurnContext): Decision | Promise<Decision>
  afterModel?(ctx: TurnContext, msg: AssistantMessage): Decision | Promise<Decision>
  beforeTool?(ctx: TurnContext, call: ToolCall): Decision | Promise<Decision>
  afterTool?(ctx: TurnContext, call: ToolCall, result: ToolResult): Decision | Promise<Decision>
}
```

### `@lugos/provider-openai-compatible`

One adapter for any OpenAI-compatible inference API, whether hosted in the EU or self-hosted.

- **Chat completions** with SSE streaming, tool calls and JSON-schema structured output.
- **Embeddings** in batches.
- **Audio transcription** (`/audio/transcriptions`, multipart upload), for dictation and voice input.
- **Resilience.** Retries with jitter, `Retry-After` support, timeouts and cancellation.
- **Usage accounting.** Usage is mapped to tokens and, with a price table, to money.
- **Bring your own `fetch`**, for proxies, tests or edge runtimes.

```ts
const provider = openAICompatible({ baseURL, apiKey: () => key })
provider.chat('model-id')            // ModelPort
provider.embedder('embedding-model') // embed(texts, signal) => number[][]
provider.transcriber('whisper-model') // transcribe(audio: Blob) => { text, segments? }
```

### `@lugos/tools`

Tools are typed, bounded and honest about what they do.

- **Schemas.** Input and output are defined with Standard Schema, converted to JSON Schema for the model and validated before execution.
- **Declared effect.** Each tool declares `effect: 'read' | 'write' | 'external'`. Policies, such as approval or denial in public contexts, can key on it.
- **Approval.** `needsApproval` is a boolean or a predicate on the arguments.
- **Limits.** Each tool has a timeout and a cap on result size (`maxResultBytes`), with safe truncation.

### `@lugos/rag`

Retrieval that can't be talked out of its boundaries.

- **Chunking.** Recursive or Markdown-aware, with size and overlap.
- **Idempotent indexing.** Content hashes avoid re-embedding unchanged documents.
- **Mandatory filters.** A filter such as `{ status: 'published' }` is always combined with AND. Neither the model nor the caller can override it.
- **Citations and abstention.** Every hit carries its source. Below a score threshold, the retriever returns `abstain: true` instead of weak context.
- **`retrievalTool(retriever)`** exposes the retriever to an agent as a ready-made tool.
- **Vector-store agnostic** through `VectorPort`. A PostgreSQL/pgvector adapter fits in a few dozen lines on your side.

### `@lugos/hitl`

Humans stay in charge of what matters.

- **Persisted approval requests**, with the states `pending`, `approved`, `rejected`, `edited` and `expired`, plus assignees and expiry.
- **Resume after a decision.** Approval works for an interrupted agent run or a suspended workflow, even after a restart.
- **Review queues outside chat.** For example, "generated summaries waiting for the editor's validation".
- **Audit trail** of who decided what, and when.

### `@lugos/guardrails`

- **Input guards**: length, prompt-injection rules or classifiers, personal-data detection.
- **Output guards**: schema validity, closed UI catalogues, mandatory citations.
- **Abstention**: `abstainUnless(predicate, message)` returns a clear "I don't know" rather than an invention.
- **Failure handling.** Bounded corrective retries (`maxRetries`), or tripwires that stop the run immediately.

### `@lugos/workflow`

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

- **Threads** scoped by resource and thread.
- **Context management.** A sliding window, with summarisation of older turns.
- **Working memory.** A small, schema-validated profile that the agent maintains explicitly.
- **Semantic recall** of past messages through `VectorPort`, with `topK`, surrounding range and scope.
- **Opt-in and visible.** Memory is a middleware (`memoryMiddleware`). Nothing is remembered unless you plug it in.

### `@lugos/multi-agent`

- **`asTool(agent)`** lets one agent call another as a tool. It is the simplest and preferred pattern.
- **`handoff(agent)`** transfers the conversation to a specialist.
- **`swarm`** runs agents that pass control among themselves, with a bounded number of hand-offs.
- **`team`** runs role-based agents with goals, in a sequential or a manager-led process. It is built on `workflow`, so it is durable and resumable.

### `@lugos/evals`

- **`defineScorer`** works with code or with an LLM as a judge.
- **Datasets.** Versioned JSONL golden datasets, reproducible runs (fixed seed, pinned model) and reports in JSON and Markdown.
- **Built-in scorers:** `schemaValid`, `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, `faithfulnessJudge`, `toolCallAccuracy` and `costUnder`.
- **Unscorable cases** are reported as *not scored*, never silently as zero.
- **CI thresholds**, so that a quality regression fails the build.

### `@lugos/optimize`

Agents improve offline, and humans decide what ships.

- **What gets optimised.** The **harness specification** of an agent: system prompt, tool guidance, guards and examples. Model weights are never touched.
- **Search loop.** Candidate variants are generated, tried on a training split and the best changes are combined. Gains are measured on a **separate validation split**.
- **Accounting.** Every model call made during optimisation is recorded, with a hard cost limit.
- **Human adoption.** The output is a versioned candidate with a readable diff and an evaluation report. It is adopted only after human review.

### `@lugos/otel`

- **Opt-in tracing** with the OpenTelemetry `gen_ai.*` semantic conventions.
- **No bundled exporter.** You pass your own tracer. Message content is **not recorded** unless you enable it explicitly.

### `@lugos/protocols`

- **`ag-ui`** turns any run's event stream into AG-UI events, with an SSE encoder for chat front-ends.
- **`a2ui`** lets agents compose interfaces from a **closed component catalogue** (A2UI). The agent selects components and data; it never emits code or HTML.
- **`mcp`** provides a Model Context Protocol client, to use external tools, and server, to expose your tools. It is a separate optional package, because of its dependency footprint.
- **`a2a`** provides Agent-to-Agent protocol interoperability.

### `@lugos/testing`

- **`fakeModel(script)`** gives deterministic scripted replies, tool calls and usage.
- **`recordReplay({ dir, mode })`** records real calls once into JSON cassettes, with secrets redacted, then replays them offline.
- **`denyNetwork()`** fails the test on any unexpected outbound request.
- **Fixed clock and id generators.**

### `@lugos/elysia`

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
| M1 | `core`, `testing`, `provider-openai-compatible` |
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
