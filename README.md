# lugos

**A small, free-software TypeScript SDK for building AI agents you can trust in production.**

`lugos` is named after *Lugus* (*Lugos*), the Gaulish god of all crafts and skills; the name also echoes the Greek *logos*, word and reason. It weaves models, tools, retrieval, human review and user interfaces into agents that are **predictable, testable and cheap to run**. It is built for Bun and Web-standard runtimes and works with any chat-completions-compatible inference API.

> **Status: 0.9.0, the first release, prepared and not yet published.** Milestones M0 to M14 are accepted. 0.9 makes no stability promise: the API is the one 1.0 will freeze, but until 1.0.0 a minor release may break it. `@lugos/core`, `@lugos/testing`, `@lugos/provider-http`, `@lugos/tools`, `@lugos/rag`, `@lugos/hitl`, `@lugos/ag-ui`, `@lugos/a2ui`, `@lugos/elysia`, `@lugos/evals`, `@lugos/mcp`, `@lugos/otel`, `@lugos/a2a`, `@lugos/models`, `@lugos/context` and `@lugos/governance` exist in this repository, and their sections below describe the shipped API. Anything marked *Planned* describes the intended design. The public API changes only as [Versioning and the public API](docs/versioning.md) says.

**Vendor-neutral, no premium tier.** lugos has a single edition, released in full as free software: no paid tier, no hosted service it depends on, no toll on usage. It favours no vendor: every model, store and service is an adapter that your application constructs and passes in, and any endpoint that speaks the chat-completions wire format works the same way.

---

## Why lugos

- **Free software, all the way down.** Every package is released under the [CeCILL-C](#license) license. There is no "enterprise" edition, no feature locked behind a hosted service and no licence key.
- **Zero telemetry and no implicit network calls.** lugos never sends anything anywhere on its own. Every outbound request goes through an adapter that *you* construct and pass in. There is no default model and no string that silently resolves to a remote gateway.
- **Bun-first, Web-standard.** The core uses only Web-standard APIs such as `AbortSignal`, `TextEncoder` and `crypto.randomUUID`, with no `node:*` imports. It is tested on Bun and Node.
- **Ports and adapters.** The core only knows interfaces: `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `VectorPort`, `ApprovalStore`, `ConversationStore`, `RunStore`, `SavePort`, `Clock` and `IdGen` today, and more ports with the milestones that need them. Your domain stays yours: lugos provides mechanisms, never business policies.
- **Small core, optional packages.** There is no central god-object. You install only what you use, and each package is independent.
- **Events first.** Every run is a typed stream of events. The final result is derived from the stream, so streaming UIs, logs and tests all see the same thing.
- **Deterministic by design.** Clock, ids and model are injectable. Record-and-replay cassettes and a scripted fake model make the whole test suite run offline.
- **Budgets are first-class.** Every run has limits on steps and tokens and stops with an explicit reason when one is reached. lugos computes no money: prices, cost caps and quotas are your policy, applied in a hook that sees the run's usage.

---

## lugos and belisama

- **A sibling project.** [belisama](https://github.com/belenos-org/belisama) is a free editing library on ProseMirror, for structured articles, by the same maintainer.
- **The same promises.** Both are released under the same licence and follow the same rules: no toll, no telemetry, ports and adapters, so that every outside service goes through an adapter the application supplies. Both live in the [`belenos-org`](https://github.com/belenos-org) organisation, which gathers the free-software projects that share these promises.
- **Independent.** lugos never depends on belisama. Only belisama's optional package `@belisama/ai` may build on lugos; the rest of belisama works without it. Each keeps its own npm scope: `@lugos/*` and `@belisama/*`.
- **Where to meet.** Issues and proposals for lugos go to [`belenos-org/lugos`](https://github.com/belenos-org/lugos/issues), and those for belisama to its own repository. Report security problems privately, as described in [SECURITY.md](SECURITY.md).

---

## Packages

| Package | Purpose | Guide | Status |
|---|---|---|---|
| [`@lugos/core`](#lugos-core) | Agents, the tool loop, budgets, cancellation, middleware decisions, the event stream (M1); tool-only answers, held text, conversations, elicitation (M4); durable runs with save points and recovery, idempotency keys, unknown outcomes (M5); returned asks (M6); cached, cache-write and reasoning token counts in `Usage` (M12); the `prepareModel` request hook, `tool_not_offered` and usage reported by a tool (M13) | [guide](docs/guides/core.md) | M1, M4, M5, M6, M12, M13 |
| [`@lugos/provider-http`](#lugos-provider-http) | Chat, embeddings and audio transcription against any HTTP inference endpoint; Open Responses (M7) and Messages API (M8) models; your own body fields and identity; token details and error codes for context overflow, rate limits, quotas and overloads (M12); provider cache hints through `body`, documented and tested (M13) | [guide](docs/guides/provider-http.md) | M1, M2, M4, M7, M8, M12, M13 |
| [`@lugos/models`](#lugos-models) | Model port combinators: fall back to another model, route each model call, replay a cached reply, wait for a rate limiter; a prompt source port and its cache | [guide](docs/guides/models.md) | M12 |
| [`@lugos/context`](#lugos-context) | Request hooks over `prepareModel`: compaction with your summarizer, per-step tool selection with your rule, redaction of model requests with your function | [guide](docs/guides/context.md) | M13 |
| [`@lugos/tools`](#lugos-tools) | Typed tool definitions, input and output validation, effects, timeouts, result size caps; `idempotent` (M5); `retrying` for idempotent tools (M12); `todoTool` and `agentTool`, a subagent as a tool (M13) | [guide](docs/guides/tools.md) | M2, M5, M12, M13 |
| [`@lugos/rag`](#lugos-rag) | Markdown chunking, idempotent indexing, retrieval with mandatory filters, citations and abstention (M2); a grounding guard (M3) | [guide](docs/guides/rag.md) | M2, M3 |
| [`@lugos/hitl`](#lugos-hitl) | Approvals, elicitation and durable runs: persisted approval requests with the tool's effect and the request's reason, review queues, expiry, runs resumed once after a restart; the `ask` tool and elicitations bound to their asker (M4); a durable desk over a run store with leases, `memoryRunStore`, run statuses mapped to MCP and A2A task states (M5); managed memory run and approval stores that delete, prune and list per tenant (M14) | [guide](docs/guides/hitl.md) | M2 to M5, M14 |
| [`@lugos/governance`](#lugos-governance) | Mechanisms for an application's governance: managed stores that delete, prune and list their records per tenant, scoped views, erasure by subject, an audit trail written by an audited agent, desk and stores, and stores sealed with your keys; the policies stay yours | [guide](docs/guides/governance.md) | M14 |
| [`@lugos/ag-ui`](#lugos-ag-ui) | A run's events as AG-UI events, Server-Sent Events framing, a Web-standard request handler with resumes and activities; conversations and elicitation interrupts (M4); durable runs, unrecorded interrupts and unknown-outcome interrupts (M5) | [guide](docs/guides/ag-ui.md) | M3, M4, M5 |
| [`@lugos/a2ui`](#lugos-a2ui) | A2UI v1.0 surfaces from tool results, checked against the application's closed catalogue | [guide](docs/guides/a2ui.md) | M3 |
| [`@lugos/elysia`](#lugos-elysia) | An Elysia plugin serving agents over AG-UI, with approvals and elicitations answered through a resume, and server-side conversations (M4); durable resumes and recovery by resend (M5) | [guide](docs/guides/elysia.md) | M3, M4, M5 |
| [`@lugos/evals`](#lugos-evals) | Deterministic scorers and golden-set reports (M2); JSONL datasets, Markdown reports and CI thresholds (M4) | [guide](docs/guides/evals.md) | M2, M4 |
| [`@lugos/otel`](#lugos-otel) | Opt-in OpenTelemetry spans following the GenAI semantic conventions `v0.1.0`, in the caller's tracer; the prompt version and token details on model call spans (M12); `redact`, your redaction of recorded content (M13); the GenAI metrics through your `Meter`, and trace context on your outbound requests through a per-run carrier (M14) | [guide](docs/guides/otel.md) | M6, M12, M13, M14 |
| [`@lugos/mcp`](#lugos-mcp) | A client of MCP 2026-07-28 servers: their tools as lugos tools, annotations as effects, a server's questions as interrupts; `meta` for a tool call's `_meta`, such as its trace context (M14) | [guide](docs/guides/mcp.md) | M6, M14 |
| [`@lugos/a2a`](#lugos-a2a) | A client of A2A 1.0 agents over JSON-RPC: a remote agent as one tool, its `INPUT_REQUIRED` tasks as interrupts | [guide](docs/guides/a2a.md) | M7 |
| [`@lugos/testing`](#lugos-testing) | Fake models, record and replay, network denial, fixed clock and ids, seeded randomness, an offline embedder, vector store and conversation store, contract suites, including the run store's (M5), the prompt source's (M12), and the lifecycle and opaque-field contracts of managed stores (M14) | [guide](docs/guides/testing.md) | M1 to M5, M12, M14 |

```text
core  <- provider-http
core  <- tools, models, context
core  <- hitl, rag, evals, otel, testing
core  <- ag-ui, a2ui, mcp, a2a
core + ag-ui + hitl <- elysia
core + hitl (types) <- governance
```

All packages share one version and are released together; [Versioning and the public API](docs/versioning.md) says what the public API is and what each kind of change costs.

**Guides.** Each package has a task-oriented guide with a complete program, type-checked and run offline in CI: [core](docs/guides/core.md), [testing](docs/guides/testing.md), [tools](docs/guides/tools.md), [provider-http](docs/guides/provider-http.md), [rag](docs/guides/rag.md), [hitl](docs/guides/hitl.md), [evals](docs/guides/evals.md), [ag-ui](docs/guides/ag-ui.md), [a2ui](docs/guides/a2ui.md), [elysia](docs/guides/elysia.md), [mcp](docs/guides/mcp.md), [otel](docs/guides/otel.md), [a2a](docs/guides/a2a.md), [models](docs/guides/models.md), [context](docs/guides/context.md), [governance](docs/guides/governance.md). Start with the core guide; each guide names the next one.

**Releases.** Only the maintainer publishes, from his machine, following [the release runbook](docs/releasing.md).

**Standards.** [The conformance table](docs/standards.md) lists each standard lugos follows, its version, the parts covered and not covered, and the tests that are the evidence.

**Python and Rust.** [`python/`](python/README.md) and [`rust/`](rust/README.md) hold hand-written, idiomatic implementations of `core`, `testing`, `provider-http`, `tools`, `hitl`, `rag`, `evals` and `otel`, then `context`, `models` and `governance` (wave 3, M18) (pre-alpha, not published). The TypeScript packages are the reference: their tests are the specification, counted by a parity map per language ([`conformance/parity/`](conformance/parity/python.md)); fixtures the reference writes are reproduced byte for byte; a durable run interrupted in one language resumes in another; and each intended difference is listed in [`conformance/divergences.md`](conformance/divergences.md) with its reason ([ADR 0018](docs/decisions/0018-multi-language-ports.md)).

**Repository layout.** One folder per language ([ADR 0019](docs/decisions/0019-symmetric-language-layout.md)): [`typescript/`](typescript/AGENTS.md) holds the reference, its packages under `typescript/packages/`, their API snapshots under `typescript/api/` and the runnable examples under `typescript/examples/`; [`python/`](python/README.md) and [`rust/`](rust/README.md) each hold an implementation and its API snapshots under `api/`. What the languages share stays at the root: the cross-language suite in [`conformance/`](conformance/divergences.md), the documents in [`docs/`](docs/), the gates in [`scripts/`](scripts/AGENTS.md), and the Bun workspace that runs them (`package.json`, `bun.lock`, `biome.json`, `vitest.config.ts`).

---

## Quick look

```ts
import { defineAgent, type ToolContext } from '@lugos/core'
import { httpProvider } from '@lugos/provider-http'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

// Your own services, passed to every tool through the run's context.
type Services = { events: { search(query: { city: string; date: string }): Promise<string[]> } }
declare const services: Services
declare function readSecret(name: string): string // your secret store

const provider = httpProvider({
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

The run loop: the model decides, tools act, middleware governs. See the [package README](typescript/packages/core/README.md) for the full API.

- **`defineAgent`.** Name, static instructions, model, tools, middleware, optional typed output, budget, and injectable `clock` and `ids`. It validates the configuration and performs no I/O.
- **Model-driven tool loop.** The model chooses tools. The tool calls of one reply run concurrently (`maxParallelTools`, default 4), and their results go back to the model in call order until it answers or a limit is reached. An unknown tool, invalid input, a thrown error or a denial goes back to the model as a coded tool error `{ code, message }` (`unknown_tool`, `input_invalid`, `tool_failed`, `denied`, and `output_invalid` or `tool_timeout` from `@lugos/tools`); a tool can return one itself with `toolError(code, message)`, and `isToolError(value)` tells such a value from a plain object of the same shape.
- **Tools receive the caller's context.** `agent.run(input, { context, signal, model? })` passes `context` to every tool as `ctx: { context, signal, step, callId }` and to every hook. There is no service locator: your services travel in `context`. `model` replaces the agent's model for one run, with the same `id`, for example to use the end user's own key.
- **Budgets as a mechanism.** `maxSteps`, `maxInputTokens` and `maxOutputTokens`, checked before each model call against the usage counted so far; the request carries the output tokens left. A model call that reports no usage, or an invalid count, is charged at its worst case and marked `estimated`; a model call that was never sent (`requestSent: false`) is not charged. A reply that reports more than its bound is counted as reported, so the run can go over `maxOutputTokens` once, visibly in that call's `usage` event, and no further model call starts. Hooks see the run's usage (`ctx.usage`): a price cap or a quota is a `beforeModel` hook of yours that denies. A run always ends with an explicit `stopReason`: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`, or with `run.error` and a stable code such as `model_incomplete`, `tool_call_missing`, `conversation_failed`, `lease_lost` or `run_store_failed`.
- **Request hook (M13).** A middleware's `prepareModel(ctx, request)` rewrites the messages and tools of the request a model call sends, once `beforeModel` proceeded; the hooks run in declaration order, each on the previous one's result. The rewritten request is a view: the transcript, the run state, the stores and the events keep the original. The core checks it: system messages unchanged and tools a subset of the agent's own, else the run ends with `run.error` code `request_invalid` before the model call; the budget is computed on the request actually sent. A tool call to a tool the step did not offer gets the tool error `tool_not_offered` and never runs. The offered names are not saved, so tool selection is not an authorization boundary across a recovery from a `reply` save point: a caller who narrows effects per tenant also denies those tool calls in `beforeTool`. `@lugos/context` builds compaction, tool selection and redaction on this hook.
- **Usage reported by a tool (M13).** `ctx.reportUsage(usage)` reports tokens a tool spent, such as a subagent's model calls: the reports of one tool call are summed, charged to the run's budget in a `usage` event when it settles, and journaled so that a recovery charges them once.
- **Usage details.** `Usage` also carries `cachedInputTokens`, `cacheWriteInputTokens` and `reasoningTokens` when the provider reports them: subsets of the totals, absent when unknown, never estimated, and not read by budgets. `addUsage` sums two usages.
- **Middleware decisions.** Hooks before and after every model call and every tool call. Each hook receives a `StepContext { runId, step, messages, usage, context }`, where `usage` is the run's usage so far, and returns a `Decision`:
  - `proceed` lets the step run;
  - `deny` stops the step with a reason;
  - `guide` sends feedback to the model so it reconsiders;
  - `interrupt` pauses the run for a human (from `beforeModel` and `beforeTool`).
- **Interrupt and resume.** A tool call with `needsApproval`, or an `interrupt` decision, ends the run with `interrupted` and a versioned, JSON-safe `SerializedRunState`. `agent.run(undefined, { resume: state, approvals })` **resumes it later, in another process**, with the same `runId`, and the budget still holds across the pause. An approved answer may carry an edited input; a denied one may carry a reason, which goes back to the model. `@lugos/hitl` persists the requests in between.
- **Tool-only answers.** `toolChoice` (`'auto'`, `'none'`, `'required'` or one named tool) is sent with every model request. `endOn` names an **end tool**: the value that tool returned, once `afterTool` lets it through, ends the run with `end` and is the run's output. Its errors, denials and hook-built values go back to the model, which repairs them within `maxSteps`. With `endOn` the run is in tool-only answer mode: no `text.delta` is ever emitted, and a complete reply without a tool call ends the run with `run.error` code `tool_call_missing`. The loop enforces this whatever the provider does with `toolChoice`: a provider may ignore `tool_choice`, and an `afterModel` hook that guides a text-only reply gives the model a second attempt. Give the end tool an output schema (only `defineTool` tools with an `output` schema are validated), so that only a valid value can end the run.
- **Held text.** With `streamText: 'held'`, a reply's text reaches no event until `afterModel` proceeds; it is then emitted as one `text.delta`. A guided, denied, incomplete or aborted reply emits no text. The default, `'live'`, streams each delta as it arrives.
- **Conversations.** `agent.run(input, { conversation: { store, id, last? } })` loads the last `last` exchanges (default 10) of conversation `id` from a `ConversationStore` before the first step, as `user` and `assistant` messages: the only history that reaches the model comes from the store, never from a client. A run that ends with `end` appends one exchange `{ runId, input, output }`; that append is the run's commit point, and a store that fails ends the run with `run.error` code `conversation_failed`. A store keeps one exchange per `runId`, so an append repeated after a crash stores nothing. A resume appends to the conversation its state carries. Derive the `id` from your authenticated user and the thread, for example `JSON.stringify([user, threadId])`, never from the thread alone. Overlapping runs of one conversation append in the order they finish.
- **Elicitation.** A tool with `elicitation(input)` asks the user a question with an MCP form (`{ message, requestedSchema }`) instead of acting: its call interrupts, and the resume `{ answer: 'approved', content }` runs it once with `ctx.answer` equal to `content`; `{ answer: 'denied', action: 'decline' | 'cancel' }` gives the model a denied result. `askTool()` in `@lugos/hitl` is the ready-made one.
- **Durable runs.** `agent.run(input, { durable })`, where `durable` is a `SavePort`, makes a run survive the death of its process. At each **save point** the run hands the port a save and waits for its answer, one save at a time: `created` (before `run.started`), `model` (before each model call), `reply` (once a reply is kept, before its text and tool calls), `begin` and `settle` around each `write` or `external` tool call, `interrupt`, and `end` on every terminal outcome. A save answered `lost` (another execution took the run over) ends the run with `run.error` `lease_lost`; a save that rejects or throws ends it with `run_store_failed`; nothing is saved afterwards. The desk of `@lugos/hitl` implements the port over a `RunStore`.
- **Recovery.** Resuming a checkpoint (a state with `saved: { point }`) with `durable` **recovers** the run from its latest save point: from `model`, the lost model call is charged its worst case, marked `estimated`, and is not counted as a step, so a crash during a model call costs one more model call; from `reply`, no model call is made, held text is emitted again and the reply's tool calls run. Resuming a checkpoint without `durable` throws `LugosConfigError`. A run's usage across a crash is the sum of the `usage` events of all its executions.
- **Idempotency keys.** Every tool call, durable or not, gets `ctx.idempotencyKey`, the string `runId:step:index`, unique across runs and stable across an interrupt, a resume and a recovery: forward it to the service the tool calls, for example as an HTTP `Idempotency-Key` header. A tool declares `idempotent: true` only when executing it again with the same key has no further effect, because it or its service deduplicates by key.
- **Unknown outcomes.** A durable run journals each `write` or `external` tool call by its key: `begin` before `execute`, `settle` with the outcome. A journaled outcome is never executed or asked about again. A call that began and never settled has an **unknown outcome**: an `idempotent` tool runs again with the same key; any other interrupts the run with an approval request carrying `outcomeUnknown: { key }`. Approved, it runs once more with the same key (one approval allows one attempt); denied, the model receives the tool error `tool_outcome_unknown`, so it never assumes the action did not happen.
- **The guarantee.** `execute` of a `write` or `external` tool runs **at most once per idempotency key and per human approval**, unless the tool declares itself idempotent; `read` tools and hooks run at least once. A tool that dies during `execute` cannot be known to have run: that is what the unknown outcome hands to a human.
- **Structured output.** With an `output` schema (a Standard Schema that also provides its JSON Schema, or a JSON Schema plus a Standard Schema validator), the model is asked for JSON and the run's `output` is the validated, typed value.
- **Cancellation** through `AbortSignal`: the signal travels in every model request and tool context, and the run ends at once with `aborted`. Aborting a durable run saves its end and ends it for good, and a save is never abortable, so a hung run store blocks an abort (see [Operating durable runs](#operating-durable-runs)).
- **Returned asks.** A tool that has started work can still ask the user: `execute` returns `toolElicitation(elicitation, carry?)`, and the call interrupts like an elicitation. Approved with `content`, the same tool call runs again, with the same `callId` and idempotency key, `ctx.answer` and `ctx.carry`, the JSON value the tool handed to its next execution; denied, the model receives a denied result. In a durable run each execution is journaled as a new attempt. `@lugos/mcp` answers a server's questions this way. The `carry` is stored with the run's state and never reaches a client.
- **Unique tool names.** `defineAgent` refuses two tools with one name, with `LugosConfigError` naming it.
- **Typed event stream** (`AgentEvent`), with 11 event types: `run.started` (with the id of the run's model), `step.started`, `text.delta`, `object.delta` (declared, not emitted yet), `tool.call`, `tool.result`, `decision`, `interrupt`, `usage`, `run.finished` and `run.error`. `run.result` is folded from the same events.

```ts
import type { AssistantMessage, Message, ModelRequest, ModelStreamPart, PrepareContext, PreparedRequest, ToolCall, ToolResult, Usage } from '@lugos/core'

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
  // M13: makes no decision; returns the { messages, tools } to send, checked by the core.
  prepareModel?(ctx: PrepareContext<Context>, request: PreparedRequest): PreparedRequest | Promise<PreparedRequest>
}

export type StepContext<Context = unknown> = {
  runId: string
  step: number
  messages: readonly Message[]
  usage: Usage // the run's usage so far
  context: Context
}
```

### `@lugos/provider-http`

One adapter for HTTP inference endpoints in three wire formats, whether hosted in the EU or self-hosted. See the [package README](typescript/packages/provider-http/README.md) and the [wire-format matrix](docs/context/wire-formats.md).

- **Chat completions** with SSE streaming, tool calls and JSON-schema structured output.
- **Open Responses** 2026-04-24 (`provider.responses(modelId)`), the second wire format: stateless, with the whole history at each model call, `store: false` and no stored item referenced; refusals and annotations are dropped, and reasoning items with encrypted content are kept as *provider data* and sent back; with `reasoningText: true`, so is raw reasoning text, for servers that return no encrypted content. `max_output_tokens` is sent as is, even below 16, so on a server that refuses that a run near the end of its budget may end with `run.error` instead of `budget`.
- **Messages API** 2026-10-21 (`provider.messages(modelId, { maxTokens })`), the format Anthropic defines, the third wire format: thinking blocks come out as provider data and go back unchanged within a tool loop; `temperature` and `seed` are not sent.
- **Bring your own endpoint.** A base URL may carry a query (`?api-version=…`), kept after each path. `body` adds your own fields to every model call's body, on the provider or per model; the fields a model sets are refused.
- **Your identity, never lugos's.** lugos sets no user or agent id; pass yours per run through a per-run model's `headers` or `body` (`safety_identifier`, `metadata.user_id`). A user id is personal data: send a hashed one.
- **Embeddings** in batches, returned in input order.
- **Audio transcription** (`/audio/transcriptions`, multipart upload), for dictation and voice input.
- **Resilience.** Retries with exponential backoff and jitter, `Retry-After` support, and cancellation through the request's signal.
- **Usage reporting.** Reported tokens are mapped to `Usage`, with the cached, cache-write and reasoning token counts each wire format reports.
- **Cache hints (M13)** are `body` fields: the Messages API's top-level `cache_control: { type: 'ephemeral' }`, or `prompt_cache_key` on chat completions and Open Responses (at most 64 characters there); a key per tenant goes in a per-run model built with its own `body`. Cached reads come back as `cachedInputTokens`. Compaction, per-step tool selection and a redaction changed mid-run change the cached prefix: compact in chunks and keep the tool list stable.
- **Error codes.** A failure says why when the wire format signals it: `context_overflow`, `rate_limited`, `quota_exceeded` or `overloaded`, with `retryable` telling whether a later attempt may succeed; a response sent with `x-should-retry: false` is not retried.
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
import { httpProvider } from '@lugos/provider-http'

declare function readSecret(name: string): string // your secret store
declare function userKey(): Promise<string> // the end user's own key, if any

const provider = httpProvider({
  name: 'my-provider',
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})
provider.chat('my-model') // ModelPort, id 'my-provider:my-model'
provider.chat('my-model', { apiKey: () => userKey() }) // same id, a personal key: pass it as RunOptions.model
provider.responses('my-model') // ModelPort over Open Responses, same id 'my-provider:my-model'
provider.messages('my-model', { maxTokens: 4096 }) // ModelPort over the Messages API, same id
provider.chat('my-model', { body: { safety_identifier: 'hashed-user-id' } }) // your own body fields
provider.embedding('my-embedding-model') // embed({ values, dimensions?, signal }) => { embeddings, usage? }
provider.transcription('my-speech-model') // transcribe({ audio, mediaType, language?, signal }) => { text, segments, language? }
httpProvider({ baseURL: 'http://localhost:8080/v1' }) // a local server, no key
httpProvider({ baseURL: 'https://inference.example.com/v1', maxTokensField: 'max_completion_tokens' })
```

### `@lugos/models`

Keeps an agent answering when a provider fails, without a change to the core. See the [package README](typescript/packages/models/README.md).

- **`fallbackModel(ports, { shouldFallBack?, onFallBack? })`** moves a model call to the next port when the current one fails before its first part, by default only on a failure marked `retryable: true`. Once a part was yielded, a failure passes through; a finish, a refusal included, is never a reason to fall back, and an aborted model call never falls back.
- **`routedModel(choose, { id })`** streams each model call from the port your `choose(request)` returns.
- **`cachedModel(port, cache, { key?, onError? })`** replays a complete reply stored in your `ModelCache`, at zero usage, and stores only complete replies; a store that fails is a miss, never a failed model call.
- **`rateLimited(port, limiter)`** waits for your limiter's `acquire` before each model call and calls the `release` it returns exactly once, on the end or on abort.
- **Prompts.** `PromptSource` is the port of your prompt registry: a prompt by name and by immutable version or movable label. `cachedPromptSource(source, { maxAgeMs, clock, fallback? })` keeps a version forever and a label for `maxAgeMs`, serves a stale prompt while it revalidates or while the registry is down, and shares one source call between concurrent reads.
- **Mechanisms, not policies.** No default model, chain, routing rule, cache store, lifetime, rate or label; no timer and no clock of its own.

### `@lugos/context`

Controls what each model call sends, over the core's `prepareModel` hook, never what the run keeps. See the [package README](typescript/packages/context/README.md).

- **`compaction({ trigger, summarize, keepSteps, chunkSteps, memo, namespace?, onUsage? })`** replaces the oldest steps of a long request with one user message holding your summarizer's summary, once your trigger holds; it keeps the last `keepSteps` steps without their provider data, moves the cut by whole chunks of `chunkSteps` steps, never separates a tool call from its result, and memoises each summary in your `memo`. The summarizer's usage goes to your `onUsage`, never to the run's budget.
- **`toolSelection({ select, always?, endOn? })`** offers at each step only the tools your `select` names; a hidden tool the model calls anyway gets `tool_not_offered` and never runs. Selection is not an authorization boundary across a recovery from a `reply` save point: deny in `beforeTool` what a tenant may not do.
- **`redaction(redact)` and `redactMessages`** apply your synchronous `redact(text, where)` to each user text, assistant text, tool call input and tool result of a request; the transcript, stores, events and streamed output keep the raw content. `@lugos/otel` takes the same function as `redact`.
- **Mechanisms, not policies.** No trigger, threshold, tokenizer, summary prompt, selection rule or detector of its own.

### `@lugos/tools`

Tools are typed, bounded and honest about what they do. See the [package README](typescript/packages/tools/README.md).

- **`defineTool`** returns a plain core `Tool`, so any agent accepts it.
- **Schemas.** The input is a Standard Schema that also implements Standard JSON Schema (for example `zod` 4), or a JSON Schema plus a Standard Schema validator. The model sees its draft 2020-12 JSON Schema, the input is validated before `execute` runs, and `execute` receives it typed. An optional `output` schema validates the result: a refused value goes back as `output_invalid` and the run continues. A `toolError(…)` value passes through unchanged; a plain `{ code, message }` object is a value, checked by the schema. Only tools with an `output` schema have their results validated, so give one to an end tool.
- **Declared effect.** Each tool declares `effect: 'read' | 'write' | 'external'`; `needsApproval` is a boolean or a predicate on the input; `idempotent: true` declares that the tool or its service deduplicates by `ctx.idempotencyKey`, so a durable run re-runs it after an unknown outcome without asking a human.
- **Limits.** `timeoutMs` aborts the tool's signal and returns `tool_timeout`, even if `execute` ignores the signal; the timeout signal is injectable for tests. `maxResultBytes` replaces an oversized result with `{ truncated: true, originalBytes, preview }`, valid JSON that never splits a character.
- **Retries.** `retrying(tool, { maxRetries, delayMs })` runs a tool declared `idempotent: true` again after a throw, `tool_failed` or `tool_timeout`, with the same `ctx` and so the same idempotency key; any other tool is returned unchanged and never retried. The delay and its jitter are yours.
- **A todo list (M13).** `todoTool()` returns an opt-in planning tool, whose input is the whole list and whose result is that list, and the middleware that denies a reply calling it more than once. The list lives only in the transcript.
- **Subagents (M13).** `agentTool({ name, description, effect, child, … })` runs a child agent inside one tool call: its output is the tool's value, its usage is charged to the parent's budget, its interrupts surface as one returned ask of the parent, and its run id and idempotency keys derive from the parent call's through the `ids` the child factory receives.

### `@lugos/rag`

Retrieval that can't be talked out of its boundaries. See the [package README](typescript/packages/rag/README.md).

- **Mandatory filters.** A retriever's mandatory filter, such as `[{ status: 'published' }]` or a function of the run's `context`, always comes first; caller and model clauses are added after it and can never replace it. Every hit is checked again, so even a vector store that ignores filters cannot leak a passage. An empty mandatory filter throws.
- **Citations and abstention.** Every passage carries `id`, `documentId`, `content`, `similarity` and the `source` metadata you choose to expose. Below `minSimilarity`, which you calibrate for your embedding model, the result is `{ abstain: true, passages: [] }`.
- **`retrievalTool(retriever)`** exposes the retriever to an agent as a `read` tool, named `search` by default.
- **Grounding guard.** `groundedCitations({ cited })` is a middleware that discards a reply citing a passage id that no earlier search of the run returned, and guides the model with feedback naming those ids. The mandatory filter guards retrieval; the guard keeps the model from citing a passage it never saw, such as a guessed draft id.
- **Markdown chunking.** `chunkMarkdown` cuts on headings, paragraphs, lines and words, with size and overlap, never splits fenced code, and records each chunk's heading path. It is deterministic.
- **Idempotent indexing.** `indexDocuments` re-embeds a document only when its fingerprint changes (its normalized text, metadata, chunk options and embedding model id) and replaces it atomically.
- **Vector-store agnostic** through the core's `VectorPort`; `vectorPortContract` from `@lugos/testing/contracts` checks your adapter.

### `@lugos/hitl`

Humans stay in charge of what matters. See the [package README](typescript/packages/hitl/README.md).

- **Approval desk.** `createApprovals({ store, clock })` records the approval requests of an interrupted run with assignees and a time to live, answers them, lists each assignee's queue and returns the options to resume the run.
- **What the reviewer sees.** Each record carries the tool's `effect` (`read`, `write` or `external`; none for a `beforeModel` interrupt) and the request's own reason as `requestReason`, apart from the reason of a denied answer.
- **Statuses.** A request moves from `pending` to exactly one of `approved`, `edited` (approved with a new input), `denied` or `expired`. The actor and time of each answer are recorded; repeating the same answer is harmless, and a different one is a conflict.
- **Expiry needs no timer.** A pending request past its `expiresAt` reads as `expired` and resumes as denied.
- **Survives a restart, resumes once.** Storage is any `ApprovalStore` adapter. The bundled `memoryApprovalStore` serializes with `toJSON()` and comes back with `memoryApprovalStore.fromJSON(json)`, so an approval given after a restart resumes the run with its original `runId`. Resuming claims the run by compare-and-set, so an approved tool never runs twice. `resumeOptions(runId, { agent })` reads a run recorded by another agent as missing, before any claim, so it never resumes with the wrong agent's tools.
- **Questions to the user.** `askTool()` is a `read` tool, named `ask` by default, whose input is an MCP 2026-07-28 form request (`message`, `requestedSchema` limited to MCP's flat primitives); any other input gets `input_invalid` and nothing is asked. A valid call interrupts with an elicitation; the accepted answer is checked with `checkElicitation(requestedSchema, content)`, and the resumed `ask` call gives the model MCP's `{ action: 'accept', content }`. A declined or cancelled answer gives the model a denied result.
- **Bound to the asker.** `desk.record(events, { assignees, ttlMs, asker })` assigns an elicitation to its asker alone, whatever `assignees` says; an answer from anyone else returns `{ kind: 'forbidden' }`, and content that does not fit the form returns `{ kind: 'invalid' }`, both without writing. The asker is the actor of the request whose execution raised the question, so a reviewer's resume that leads the model to ask asks the reviewer. Without the desk (the core alone has no actor), binding an answer to its asker is your application's job.
- **Form rule.** `parseElicitation(params)` checks MCP's form elicitation parameters (`mode`, `message`, `requestedSchema`, nothing else) with the `ask` tool's rule and returns the form or its issues; `@lugos/mcp` checks a server's questions with it.
- **Release.** `resumeOptions` returns the claimed `version`; when the claimed run could not start, `desk.release(runId, version)` gives the claim back, and the same resume can be sent again.
- **Trust boundaries.** `ask` messages and form titles are model text: a `beforeTool` hook can guard or deny them before anything is asked. A form must never ask for passwords, API keys, access tokens or payment credentials; lugos cannot detect such a request. MCP `default` values let the model pre-fill a form, which the user reviews before submitting.
- **Durable desk.** `createApprovals({ store, clock, runs: { store, ids, leaseMs } })` returns a `DurableDesk`: run state lives in the `RunStore` under **leases**, never in the approval store. `desk.durableRun()` gives a new run its `SavePort`, whose created save creates the run's record under a lease; every later save writes under that lease and renews it. `leaseMs` has no default.
- **Leases expire without a timer.** A lease has expired once `expiresAt ≤ now`, read from the desk's `Clock`. Each execution gets its own lease owner from `ids`, and each takeover increments the record's version, the fencing token: an old owner, dead or paused, gets `lost` at its next write and ends with `lease_lost`.
- **What `resumeOptions` answers** on a durable desk: `claimed` while a lease is live; `{ reason: 'ended', end }`, the stored stop reason and output, once the run has ended (nothing runs); `{ reason: 'unrecorded', requests }` when an interrupt was saved but its requests were never recorded, to record again (a missing record never resumes as denied); otherwise it takes a new lease and returns `durable`, the run's save port with its journal. The same call **recovers a stranded run**, whose lease is absent or expired. `release` gives a lease back when the run could not start.
- **Unknown-outcome requests** are recorded with `outcomeUnknown: { key }` and assigned by your `assign`, like any approval request; `answer` with an edited `input` returns `{ kind: 'invalid' }`, since the retry runs with the same key and so with the same input.
- **`memoryRunStore()`** is an in-memory `RunStore`, for tests and single-process applications; a run store over a database is your adapter, checked with `runStoreContract`.
- **Managed memory stores (M14).** `memoryRunStore({ clock })` and `memoryApprovalStore({ clock })` return managed stores: every method takes an optional last scope `{ tenant, labels }`, and `delete`, `prune` and `list` act per tenant, stamped with the clock (see [`@lugos/governance`](#lugos-governance)). Without options they return the stores they returned before, unchanged; the approval store's JSON form keeps tenants, labels and times, and an older JSON form still loads.
- **Run and task statuses.** `runStatus(record, now)` derives `running`, `stranded`, `interrupted`, `finished` (with the stop reason and output) or `failed` from a run record. `mcpTaskStatus` and `a2aTaskState` map it to MCP Tasks' `TaskStatus` (2026-07-28 extension) and A2A 1.0.1's `TaskState`, for an application that serves lugos runs as tasks; lugos serves neither protocol and depends on neither specification:

  | Run status | MCP `TaskStatus` | A2A `TaskState` |
  |---|---|---|
  | `running`, `stranded` | `working` | `TASK_STATE_WORKING` |
  | `interrupted` | `input_required` | `TASK_STATE_INPUT_REQUIRED` |
  | `finished: end` | `completed` | `TASK_STATE_COMPLETED` |
  | `finished: max_steps` or `budget` | `completed` | `TASK_STATE_FAILED` |
  | `finished: denied` | `completed` | `TASK_STATE_REJECTED` |
  | `finished: aborted` | `cancelled` | `TASK_STATE_CANCELED` |
  | `failed` (a `run.error`) | `completed` | `TASK_STATE_FAILED` |

- **A wider scope.** `@lugos/hitl` holds approvals, elicitation and durable runs. A durable run answers an unknown outcome through an approval request, so recovery needs a desk, and so an `ApprovalStore`, even in an application without approvals. This placement is reviewed before the API freeze (M8).
- **Without `runs`**, a claim is released only when the run could not start: a run claimed by a process that dies mid-run stays claimed, and resuming it from another copy of its state risks running its tools twice.

#### Operating durable runs

- **A durable run with `write` or `external` tools needs a desk**, because its unknown outcomes are answered through approval requests.
- **Size `leaseMs`** above the longest gap between two save points of a run, plus the clock skew between the processes that may take it over. Between two saves a run may run `read` tools, hooks, output checks and the conversation append; only you know those durations. **Safety comes from fencing and idempotency keys, not from clocks**: a lease that expires too early costs a takeover and an unknown-outcome request, never a second execution without a decision.
- **Aborting a durable run ends it for good**: it saves its end and is never recovered. A graceful shutdown must not abort its runs; let their leases expire instead. A durable resume whose signal had already aborted leaves its lease to expire.
- **A hung run store blocks an abort**, as a hung conversation append does: a save is never abortable, so the store never disagrees with the events. Its timeout is the adapter's.
- **Recovering a stranded new run** is your call: `desk.resumeOptions(runId, { agent })`, then `agent.run(undefined, { resume, approvals, durable })` with the same per-run `context` and `model` the run started with. A run answered **`missing`** never saved anything: **start it again only once the first process is known to be dead**, otherwise its work may run twice under different keys. lugos cannot detect this.
- **A re-recorded elicitation is bound to the actor who resent the resume** (see [`@lugos/elysia`](#lugos-elysia)).

### `@lugos/governance`

The mechanisms an application's governance needs, outside the core. See the [package README](typescript/packages/governance/README.md).

- **Managed stores.** `ManagedRunStore`, `ManagedApprovalStore` and `ManagedConversationStore` are store adapters that also `delete` a record by id, `prune` records last written before a time, and `list` summaries with closed filters and a cursor, each method taking an optional last scope `{ tenant, labels }`. They are extension types: the core and its ports do not change, and a managed store goes wherever a store goes. Your database adapter runs the lifecycle contracts of `@lugos/testing/contracts`.
- **Tenants and subjects.** A tenant partitions every method; an absent tenant is its own partition, never a wildcard. `scoped(store, scope)` binds a scope once per request; record labels such as `{ subject }` let `forget(stores, { labels, scope })` delete every record of one person, runs first, then approvals, then conversations, so that no decided request can be decided again.
- **An audit trail.** `auditedAgent`, `auditedDesk` and `audited` stores write JSON-safe audit entries to your sink: who started, resumed and answered, every refused answer, each hook decision, claim and deletion. Entries hold no tool input, message or output by default. The sink is awaited and fail-closed: an entry it refuses stops what it audits with `audit_failed`.
- **Your keys.** `encrypted(store, { keys })` seals each content field with AES-256-GCM and your key ring, bound to its record, field, store and tenant; ids, times and labels stay clear so that the store still filters and orders. Rotation needs no migration.
- **Policies stay yours.** No retention period, sweep, timer, role, key, default tenant or environment variable; `prune` without a finite `before` and `forget` without labels reject. lugos makes no claim of compliance or certification.

### `@lugos/evals`

Measure an agent offline. See the [package README](typescript/packages/evals/README.md).

- **Deterministic scorers:** `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, and `schemaValid`, plus `defineScorer` for your own. A scorer reads a run's events and `RunResult` and returns a score in [0, 1].
- **Unscorable cases** are reported as *not scored*, never silently as zero.
- **`runGoldenSet({ cases, run, scorers })`** runs the cases one after another and returns a JSON report with, per scorer, the mean over scored cases and the scored and not-scored counts. A deterministic run gives the same report every time.
- **Example.** [`typescript/examples/golden-set`](typescript/examples/golden-set/README.md) runs a 30-question golden set offline, with a scripted model and a deterministic embedder.
- **Datasets.** `readCases(text)` reads JSONL text (one case per line, in file order) that you version with your code; a malformed line or a repeated `id` throws `LugosConfigError` naming the line. It touches no file system.
- **Markdown reports.** `formatReport(report)` renders a report as deterministic Markdown, with no date: the same report gives the same bytes.
- **CI thresholds.** `checkThresholds(report, { [scorer]: minimum })` returns one check per scorer; a scorer with no scored case fails, and not-scored cases never count as 0. Failing the CI job is your script's decision.
- **No packaged LLM judge.** A scorer is an asynchronous function: write one over your own model with `defineScorer`.

### `@lugos/otel`

Traces runs with OpenTelemetry, only when you ask. See the [package README](typescript/packages/otel/README.md).

- **`tracedAgent(agent, { tracer })`** returns an agent whose runs re-yield the inner agent's events unchanged and record spans derived from them, in the tracer you pass: `invoke_agent {agent}` (INTERNAL), one `chat {model}` (CLIENT) per step and one `execute_tool {tool}` (INTERNAL) per tool call, children of the agent span, with the attributes of the GenAI semantic conventions `v0.1.0` (`GEN_AI_SEMCONV`) and the run's usage.
- **Nothing without it.** lugos never reads the global tracer provider or the active context; `parent` sets the agent span's parent explicitly. `@opentelemetry/api` is a peer dependency, and you bring your own SDK and exporter.
- **No content by default.** `content: 'span'` records the run's input and output and the tool calls' arguments and results on the spans; the default, `'none'`, records no message content. `redact: (text, where) => string` (M13), your function, replaces what must not reach the backend in each recorded string; `@lugos/context` takes the same function for model requests.
- **Stop reasons are values.** A run that ends `max_steps`, `budget`, `denied`, `aborted` or `interrupted` leaves its span status UNSET; tool errors and `run.error` set `error.type` and status ERROR.
- **Prompt and token details.** `prompt: { name, version }` sets `gen_ai.prompt.name` and `gen_ai.prompt.version` on each `chat` span; a `chat` span also carries the cached, cache-write and reasoning token counts its model call reports, when not zero.
- **GenAI metrics (M14).** `meter`, your `Meter`, records the 14 instruments of `v0.1.0` (model call durations, chunk times, exact token counts, run durations and counts, tool call durations), folded from the same events and clock as the spans; no metric attribute holds a run id or a caller attribute. Token measurements are recorded only for exact usage, a documented departure from the conventions.
- **Trace propagation (M14).** `traceCarrier(propagator)`, one per run with your propagator, is filled by `tracedAgent`'s `carrier` option with the open `chat` span, else the agent span; your model, A2A and MCP request callbacks read its `headers()`. lugos never uses the global propagator or an active context.
- **Limits.** The conventions are in *Development* and may rename attributes; spans and chunk times are timed when the consumer pulls each event; no log events.

### `@lugos/ag-ui`

Streams a run to any AG-UI 1.0 client. See the [package README](typescript/packages/ag-ui/README.md).

- **`aguiEvents`** is a pure mapping of a run's events to AG-UI events, with the client's `threadId` and `runId`: text messages, steps, tool calls and results, usage as a `CUSTOM` event, and a clean end (`success`, `cancelled`, `interrupt` or `RUN_ERROR`). The same events always give the same AG-UI events.
- **`aguiHandler`** takes a `Request` whose body is a `RunAgentInput` and returns a `Response` streaming Server-Sent Events, one event per frame, on any Web-standard server. The application's `start` hook chooses the input, context and per-run model, or refuses with a `Response` such as 401 or 429.
- **Interrupts and resumes.** An interrupted run ends with an AG-UI interrupt outcome, one interrupt per approval request, carrying the request's reason, its expiry and the tool's effect. The `interrupts` hook that records them receives the request context of the AG-UI run that raised them. A body with `resume` entries resumes the run; a resumed run is detached from the client, so an approved tool is never left half done. When a claimed run cannot start, the handler calls the `release` that the `resume` hook returned before answering 500, so the same resume can be sent again.
- **Elicitation interrupts.** An elicitation maps to an interrupt with `reason: 'elicitation'`, the form's `message`, the form in `metadata.lugos.requestedSchema`, and a `responseSchema` describing MCP's `ElicitResult`: `{ action: 'accept', content }`, `{ action: 'decline' }` or `{ action: 'cancel' }`.
- **Conversations.** With `conversations`, a `ConversationStore`, a new run whose `start` returns a `conversationId` loads and extends that conversation; a resume never gets an id and appends to the conversation of the run it resumes. The client's `messages` are never history, and the handler never derives the id from the client's `threadId`.
- **Tool-only answers and held text.** With `endOn`, no `TEXT_MESSAGE_*` event is sent: the end tool's value is `RUN_FINISHED`'s `result`, and a text-only reply ends the stream with `RUN_ERROR` code `tool_call_missing`. The end tool's input still streams as `TOOL_CALL_ARGS` before it is validated: a client renders `RUN_FINISHED.result` or an activity, never those arguments. With held text, a guided or denied reply sends nothing.
- **Durable runs.** A `durable` save port returned by `start` makes a new run durable: its record is created before `RUN_STARTED` is written. A resume runs with the `durable` its `resume` hook returns, the save port over the claimed run; a `durable` from `start` is ignored on a resume. A client disconnect aborts a new run, and aborting a durable run ends it for good.
- **Unrecorded interrupts.** The `resume` hook may answer `{ unrecorded: events, runId }` (`AguiUnrecorded`) for a durable run whose interrupt was saved but never recorded: the handler runs its `interrupts` hook on those events with the request's context, as after a run that interrupts, and streams the interrupt outcome; nothing runs and no model call is made.
- **Unknown outcomes.** An unknown-outcome request maps to an interrupt with `reason: 'outcome_unknown'`, the request's reason as `message`, the `toolCallId`, and `metadata.lugos.effect` and `metadata.lugos.idempotencyKey`: approved, the tool runs again with that key; denied, the model receives `tool_outcome_unknown`.
- **Activities.** An `activities` function turns events into `ACTIVITY_SNAPSHOT`s, for example A2UI surfaces.
- **What reaches the browser.** Tool results reach the client as they reach the model, and an elicitation's message and form reach it as the tool returned them. Run state (with a returned ask's `carry`), instructions, decision reasons and `run.error` messages never do, and the client's `tools`, `context` and `state` never reach the model.

### `@lugos/a2ui`

Agents show interfaces that a renderer can trust. See the [package README](typescript/packages/a2ui/README.md).

- **Closed catalogue.** `readCatalog` reads the application's own A2UI v1.0 catalogue, shipped as JSON and never fetched. A component, property or common type it does not declare is refused.
- **Validation as values.** `checkMessages` returns the errors of a payload, with A2UI codes and JSON Pointer paths, and never throws. It checks the schema and the integrity rules: one root, unique ids, resolved references, everything reachable, no cycle, allowed parents and children.
- **Fail closed.** `a2uiPayload(catalog)` is a tool's output schema: an invalid interface goes back to the model as `output_invalid`, so it can repair it. `a2uiActivity(catalog)` turns only valid surfaces into AG-UI activities.
- **Fixed schema, pure render.** The model fills the application's own blocks; the application's code compiles them into one `createSurface`. The agent never writes code or HTML.

### `@lugos/mcp`

Uses an MCP server's tools from a lugos agent. See the [package README](typescript/packages/mcp/README.md).

- **`connectMcp({ url, fetch })`** connects to a server speaking MCP 2026-07-28, through the official TypeScript client SDK and the `fetch` you pass, lists its tools once and returns them as lugos tools, with `close()`. A server that cannot be reached or does not speak 2026-07-28 rejects with `LugosError` code `mcp_unavailable`. Importing the package touches no global and makes no request; the first `connectMcp` loads the SDK, whose zod adds two `globalThis` keys.
- **Names are never rewritten.** A tool's name is `prefix + MCP name`; an invalid, too long or repeated name rejects with `LugosConfigError`, and `include` drops tools.
- **Effects from trust.** An untrusted server's tools are `external` and not idempotent, MCP's own defaults; only `trust` lets the server's annotations make a tool `read`, `write` or idempotent, and `effects` sets one by name. lugos sets no approval policy: `needsApproval` is yours.
- **Calls.** Each tool sends `tools/call` with the run's signal and gives the model the result's `structuredContent`, else its `content`; server errors are `tool_failed` values. Input schemas are passed verbatim, `$ref` included, and never fetched.
- **Server questions are interrupts.** A server that answers `input_required` with form questions interrupts the run, one question at a time; the resume retries `tools/call` with the answers and exactly the server's `requestState`, under a JSON-RPC id of its own, even in another process over a new connection. `maxRounds` caps the rounds; URL-mode questions, sampling and roots requests end the call `tool_failed`. The `requestState` travels in the request's carry: stores of run state hold it and are sensitive.
- **An untrusted server's text is untrusted content.** Tool results reach the model in `tool` parts, but tool descriptions and input schemas reach it as tool definitions, which that rule does not contain: choose servers with `include`, or wrap the tools.
- **Trace context in `_meta` (M14).** `meta: (ctx) => Record<string, string>`, read with each tool call's context, sets keys in `params._meta` of each `tools/call`, every round included, such as a `@lugos/otel` trace carrier's `traceparent`; a key the protocol reserves fails the tool call. Without it, no `_meta` key is added.
- **Tested against the official suite.** The applicable client scenarios of the MCP conformance suite (0.2.0-alpha.12) are ported as offline tests against an in-process server built with the official server SDK.

### `@lugos/a2a`

Uses a remote A2A 1.0 agent from a lugos agent. See the [package README](typescript/packages/a2a/README.md).

- **`connectA2a({ url, fetch })`** reads the agent card once at `<url>/.well-known/agent-card.json`, through the official A2A JavaScript SDK (`@a2a-js/sdk` 1.3.0) and the `fetch` you pass, and returns `{ tool, card }`: the remote agent as one lugos tool. A card that cannot be read or offers no JSON-RPC interface at A2A 1.0 rejects with `LugosError` code `a2a_unavailable`. Importing the package touches no global and makes no request.
- **Only where you said.** The card's JSON-RPC endpoint must be on the URL's origin, or on one you list in `origins`, else `connectA2a` rejects with `LugosConfigError`; no redirect is followed; `headers` is read at each request and may not set `A2A-Version` or `Content-Type`.
- **Names are never rewritten.** The tool is named `name`, or the card's name, which must match `^[a-zA-Z0-9_-]{1,64}$`. Its description is the card's description and skills, untrusted text: wrap the tool to replace it. The tool is `external` and not idempotent unless you set `effect`; `needsApproval` is yours.
- **Tool calls.** Each sends one blocking `SendMessage` with `messageId` `<idempotencyKey>:<round>` and the run's signal; a direct reply or a completed task is the value `{ text, data?, files?, taskId?, contextId? }`, with raw file bytes given by size only. Other task states and errors are `tool_failed` values. An abort ends the run `aborted` and sends no `CancelTask`.
- **`INPUT_REQUIRED` is an interrupt.** The task's status text becomes an elicitation with a one-field `reply` form; the resume sends the reply to the same task, even in another process over a new connection. `maxRounds` caps the asks. A durable run's unknown-outcome retry starts over at round 0 with the same `messageId`.
- **Node and Bun only**: the SDK decodes raw parts with Node's `Buffer`. JSON-RPC and A2A 1.0 only; no streaming, polling or push notifications.
- **Tested against the draft client tests.** The A2A client parse tests and the TCK client requirements are ported as offline tests against an in-process server built with the official SDK, and against their golden payloads served by hand.

### `@lugos/testing`

See the [package README](typescript/packages/testing/README.md).

- **`fakeModel(script)`** gives deterministic scripted replies, tool calls and usage, and records every request it receives.
- **`recordReplay({ dir, mode, redactHeaders? })`** records real HTTP exchanges once into JSON cassettes, with secrets and the headers you list in `redactHeaders` redacted, then replays them offline. It returns a fetch function and never patches the global one.
- **`denyNetwork()`** (`@lugos/testing/deny-network`) fails the test on any unexpected outbound request.
- **`fixedClock` and `sequentialIds`** make time and ids deterministic.
- **`seededRandom(seed)`** gives a deterministic pseudo-random sequence.
- **`hashEmbedder` and `memoryVectorPort`** are a deterministic embedder and an in-memory vector store, for offline retrieval tests.
- **`memoryConversationStore()`** is an in-memory `ConversationStore`, a test double rather than a storage engine: a durable conversation store is your adapter.
- **Contract suites** (`@lugos/testing/contracts`): `modelPortContract`, `vectorPortContract`, `approvalStoreContract`, `conversationStoreContract` and `runStoreContract` are runner-agnostic cases that every `ModelPort`, `VectorPort`, `ApprovalStore`, `ConversationStore` or `RunStore` adapter passes. Since M4, `approvalStoreContract` also checks that a store keeps an elicitation, its `content` and its `action`.
- **`runStoreContract`** (M5) checks a run store: `create` never overwrites; `acquire` is a compare-and-set that takes only a free or expired lease, increments the version and never takes an ended run; `write` is fenced by the lease's owner and version and never changes the version; an `ended` record never changes; journal entries are replaced by key, whole with their `attempt` and outcome; and two concurrent writes of distinct entries both persist. `memoryRunStore()` in `@lugos/hitl` passes it.
- **New contract cases (M5), breaking for third-party stores:** `conversationStoreContract` checks that an append whose `runId` the conversation already holds stores nothing, so a commit repeated after a crash keeps one exchange per run; `approvalStoreContract` checks that a record keeps its `outcomeUnknown`.
- **`memoryPromptSource` and `promptSourceContract`** (M12) stand in for a prompt source in tests and check yours: a version or label resolves to a concrete version, an unknown one rejects with `prompt_not_found`, never with another version, and the text comes back unmodified.
- **Lifecycle contracts (M14).** `runStoreLifecycleContract`, `approvalStoreLifecycleContract` and `conversationStoreLifecycleContract` check a managed store: deletion, pruning by age, listing with a cursor and closed filters, and tenant isolation in every method; `opaqueFieldContract` checks that a store keeps any JSON value in its state slots, as sealed values need. `memoryConversationStore({ clock })` is a managed conversation store that passes them.

### `@lugos/elysia`

Mounts agents in an Elysia 1.4 application. See the [package README](typescript/packages/elysia/README.md).

- **Runs.** `POST <prefix>/agents/:name/runs` is the AG-UI endpoint of each agent, served by `aguiHandler`: a new run, cancelled when the client disconnects, or the resume of an interrupted run when the body carries `resume` entries.
- **Approvals.** `GET <prefix>/approvals` returns the caller's queue. Answers are written only by a resume, after every check: the actor first, then the named requests, then `canAnswer(actor, record, answer)` for each one, which sees the planned answer so an application can allow approving but refuse editing. A run resumes once, and only on its own agent's route.
- **Fail closed.** `actor`, `canAnswer` and `assign` are required with `approvals`, and only `true` from `canAnswer` consents. Without `approvals`, an interrupt that nobody could answer ends the run with `RUN_ERROR` `interrupt_not_recorded`.
- **Elicitations.** When a run interrupts, `actor` resolves the asker from the request whose execution raised the interrupts, and `assign(interrupts, { request, actor })` sees it; an elicitation is assigned to that asker alone. Its resume payload is MCP's `ElicitResult`: `{ action: 'accept', content }`, checked against the form, `{ action: 'decline' }` or `{ action: 'cancel' }`. An invalid payload gets 400 and an answer from anyone but the asker gets 403, both before anything is written.
- **Release.** A claimed run that cannot start (for example, a per-run model with another id) gets 500 and is released: its answers stay written, and the same resume can be sent again.
- **Conversations.** With `conversations`, a `ConversationStore`, a new run whose `start` returns a `conversationId` loads and extends that conversation. Derive the id from the authenticated user and the thread, such as `JSON.stringify([user, body.threadId])`, never from the `threadId` alone, which the client chooses. History reaches the model only from the run and the store, never from the client's `messages`.
- **Durable resumes.** With a desk created with `runs`, the application makes each new run durable in `start` (`durable: desk.durableRun()` when not `resuming`), and the plugin passes the resumed run's save port itself. 409 then means a run whose lease is live (another execution runs it) or a run that has ended.
- **Recovery by resend.** When the process running a resumed run dies, the same resume, sent again **by the actor who wrote its answers**, gets 409 while the lease is live, then recovers the run from its latest save once the lease has expired; a resend by another actor contradicts the recorded answers and gets 409. The plugin keeps no run registry: recovering a stranded new run is the application's call to `desk.resumeOptions` (see [Operating durable runs](#operating-durable-runs)).
- **Unknown-outcome payloads.** An interrupt with `reason: 'outcome_unknown'` takes the approval payloads without `input`: `{ answer: 'approved' }` runs the call again, once, under the same idempotency key; `{ answer: 'denied', reason? }` gives the model `tool_outcome_unknown`; an `input` gets 400 before anything is written.
- **Interrupts saved but not recorded are recorded again** through `actor` and `assign`, as after a run that interrupts, and nothing is denied for lack of a record. **A re-recorded elicitation is bound to the actor who resent the resume**, who may differ from the original resumer when several actors answered the first interrupt; nothing already recorded is re-assigned. That is your policy, applied through `assign` and `canAnswer`.
- **Without `runs`**, a run claimed by a process that dies mid-run stays claimed, and a later resume gets 409; resuming it by other means could run its tools twice.
- **No state of its own.** The approval store, the run store and the conversation store are the caller's adapters; sessions, rate limiting and body size limits stay in the application.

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

- [`typescript/examples/agent-with-tool`](typescript/examples/agent-with-tool): an agent with one tool, on Bun and Node.
- [`typescript/examples/golden-set`](typescript/examples/golden-set/README.md): a 30-question golden set scored with the deterministic scorers.
- [`typescript/examples/reader-conversation`](typescript/examples/reader-conversation/README.md): a reader asks questions through the official AG-UI client and gets A2UI answer cards whose citations can only name published passages the run retrieved, under the mandatory filter and the grounding guard. The agent runs in tool-only mode: a run ends only on its `answer` tool, and free text never reaches the client. Follow-ups are answered from a conversation stored on the server under the reader and the thread, and an ambiguous follow-up makes the model `ask` the reader with a form that a resume answers. Its 30-question golden set is read from JSONL, rendered as Markdown reports and checked against thresholds.
- [`typescript/examples/compacted-thinking`](typescript/examples/compacted-thinking): a Messages-format transcript with thinking blocks, compacted and sent through the Messages model over a generated cassette: no thinking block follows the summary and each tool use is followed by its result.
- [`typescript/examples/shared-redaction`](typescript/examples/shared-redaction): one redaction function for model requests and trace content.
- [`typescript/examples/governed-run`](typescript/examples/governed-run): a durable run with an approval over stores sealed with the tenant's key, audited and bound to one tenant and subject, killed after a save point, recovered, approved and resumed; then its subject is forgotten.
- [`typescript/examples/trace-propagation`](typescript/examples/trace-propagation): two concurrent traced runs put their own trace context on their model, A2A and MCP requests through per-run carriers.
- [`typescript/examples/subagent-approval`](typescript/examples/subagent-approval): a subagent's approval surfaces in its parent's run, and its carry reaches no AG-UI client.
- [`typescript/examples/summary-to-validate`](typescript/examples/summary-to-validate/README.md): publishing a drafted summary needs approval; an editor approves it, edits it or denies it from an A2UI approval surface, possibly after a restart, and the run resumes once.

---

## Non-goals

- A hosted platform, a dashboard service or a proprietary console.
- Default providers, default models or any built-in remote endpoint.
- Owning your data: storage, vectors and queues are ports, and the adapters live in your application.
- Business policies: what is "published", who may approve and how much a user may spend all belong to your domain.
- Governance policies: retention periods, roles, keys, tenants and schedules are yours; `@lugos/governance` ships the mechanisms only. lugos is a library and makes no claim of compliance or certification.

## Requirements

- Bun 1.4+ (primary) or Node 22+ (tested on Node 22, 24 and 26).
- TypeScript 5.x, ESM only.
- Any chat-completions-compatible inference endpoint for the provider package.
- The language implementations: Python 3.11 or later with no runtime dependency; Rust edition 2024, 1.85 or later, with no async runtime and no HTTP client.

## Roadmap

| Milestone | Scope |
|---|---|
| M0 (accepted) | Decisions, repository, CI, licence checks |
| M1 (accepted) | `core`, `testing`, `provider-http`, the `agent-with-tool` example |
| M2 (accepted) | `tools`, `rag`, `hitl`, basic scorers, provider authentication modes, the `golden-set` example |
| M3 (accepted) | `ag-ui`, `a2ui`, `elysia`, the grounding guard, the `reader-conversation` and `summary-to-validate` examples |
| M4 (accepted) | Trusted conversation: tool-only answers, held text, a conversation store, elicitation through a resume, `evals`: JSONL datasets, Markdown reports and CI thresholds |
| M5 (accepted) | Durable runs: a run store port with leases, idempotency keys for `write` and `external` tools, recovery at every save point, and run statuses mapped to MCP tasks and A2A task states |
| M6 (accepted) | `mcp` (client of MCP 2026-07-28) and `otel` (GenAI semantic conventions `v0.1.0`), returned asks in the core |
| M7 (accepted) | An Open Responses provider adapter and an A2A client |
| M8 (accepted) | An open model boundary: provider data, a Messages API model, any endpoint and caller identity |
| M9 (accepted) | API freeze, versioning policy, guides, a standards conformance table, archives with SBOMs tested on every runtime, `1.0` |
| M10 (accepted) | Usage tests as the SDK's executable documentation, with fault catalogues |
| M11 (accepted) | An evaluation loop from production runs: cases from finished runs, trajectory and judge scorers, feedback records |
| M12 (accepted) | `models`: fallback, routing, response caching and rate limiting of model calls, a prompt source; token details and error codes |
| M13 (accepted) | `context`: the `prepareModel` request hook, compaction, tool selection and redaction; the todo and agent tools; usage reported by a tool; cache hints through `body` |
| M14 (accepted) | `governance`: managed stores that delete, prune and list per tenant, scoped views, erasure by subject, audited agent, desk and stores, encrypting store wrappers; GenAI metrics and trace propagation in `otel`; `meta` in `mcp` |
| M15 (in exit) | Python and Rust implementations of eight packages, gated by a cross-language suite: the reference's tests as the specification, parity maps, shared fixtures and durable runs across languages |

## Contributing

See [AGENTS.md](AGENTS.md) and the `AGENTS.md` of the folder you change for the engineering rules that apply to every contributor, human or AI. Contributions are accepted under the project licence, with a `Signed-off-by` line (DCO).

## License

lugos is free software released under the **CeCILL-C Free Software License Agreement, version 1.0** (SPDX: `CECILL-C`). CeCILL-C is a weak-copyleft licence under French law, designed for **libraries and components**. Its boundary is lugos's source code, not the file or the way you link:

- You may use lugos, modified or not, in software under any licence, including proprietary software (Articles 5.3.3 and 6.3). Keep lugos's notices and state, in a text easily accessible from your software's interface (an "About" or "Third-party licences" page, for example), that it uses lugos and that lugos is governed by CeCILL-C (Article 6.4).
- If you distribute a modified lugos, your changes (including new code added into lugos) stay under CeCILL-C: identify and date them, and give access to their source code for as long as you distribute (Articles 5.2, 5.3.2 and 5.3.3). Every copy you distribute comes with the licence text (Articles 5.3.1 and 5.3.2); each npm package already contains `LICENSE` and `LICENSE.fr`.
- CeCILL-C is free software according to the FSF, but it is not OSI-approved and is not compatible with the GNU GPL: a GPL-licensed program cannot incorporate lugos.

The English text is in [LICENSE](LICENSE) and the French text in [LICENSE.fr](LICENSE.fr). Both versions are equally authoritative (Article 11.5). The agreement is governed by French law, and disputes go to the Paris courts (Article 13).

This summary is not legal advice: the licence text prevails.
