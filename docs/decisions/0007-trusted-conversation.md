# ADR 0007 — Trusted conversation: tool-only answers, held text, conversations and elicitation (M4)

- **Status:** Accepted (agent, under the delegation, 2026-11-30, after an independent review: revise, then approve with changes C1 to C3). Proposed the same day.
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33) and the clarification rule of 2026-11-30 (11:05). Two questions are left to the maintainer (see *Pending maintainer decisions*); every decision below works with the recommended default.
- **Sources:**
  - [roadmap row M4](../context/plan.md#milestones-and-exit-criteria) and the [M4 specification](../context/plan.md#m4--specification);
  - [decisions](../context/decisions.md) 08:01 (Q3), 10:15 (G1, G2), 11:05 (G3, G4, G5), 11:40 and 11:45 of 2026-11-30;
  - [review of 2026-11-30](../context/review-2026-11-30.md) and Beads `lugos-7yc`, `lugos-6wx`, `lugos-9eh`, `lugos-nhn`, `lugos-1n9`, `lugos-hxd`, `lugos-lbm`;
  - [ADR 0002](0002-core-runtime-and-provider-contract.md) (state machine, stop reasons, its amendment of 2026-11-30), [ADR 0003](0003-code-and-test-architecture.md), [ADR 0004](0004-tools-retrieval-approvals-scorers.md) (type-only ports, approvals, scorers), [ADR 0006](0006-protocols-and-elysia.md) (AG-UI mapping, resume order, sections 5 and 10);
  - M4 research of 2026-11-30, with primary sources fetched the same day: the MCP schema `schema/2026-07-28/schema.ts` (`ElicitRequestFormParams`, `PrimitiveSchemaDefinition`, `ElicitResult`), `client/elicitation.mdx`, `basic/patterns/mrtr.mdx` and the 2026-07-28 changelog; A2A v1.0.1 section 3.4 (`contextId`); the OpenAI OpenAPI `ChatCompletionToolChoiceOption` and `max_completion_tokens`; the vLLM tool-calling guide; `@ag-ui/core` 1.0.5 (`Interrupt.responseSchema`, `ResumeEntry`).

## Context

The first consumer's reader conversation answers from published articles, as A2UI cards. The review of 2026-11-30 found that the answer channel cannot be trusted, and the maintainer made it the core of M4 (11:05, G3). The research found, in the current tree:

- **The model can answer in free text.** `callModel` builds every request with `toolChoice: 'auto'` (`core/src/domain/transition.ts:202`); `AgentConfig` has no tool choice. A reply without tool calls ends the run with its text as `output` (`afterReply`, `:325`). That text bypasses the closed catalogue and the grounding guard (`lugos-7yc`). The reader example even asks the model to "end with a short sentence", so its happy path takes three model calls and its `output` is that sentence, not the card.
- **Providers do not all enforce a tool choice.** OpenAI documents `required` as "the model must call one or more tools". vLLM enforces `required` and a named choice by constrained decoding, returns HTTP 400 without `--enable-auto-tool-choice`, and does not guarantee a call for some Mistral models. How Scaleway treats `required` is unverified. lugos therefore cannot trust the provider: the loop must refuse a text-only reply itself.
- **Text is streamed before any hook decides.** Each `text-delta` part is emitted at once as `text.delta` (`transition.ts:221-224`); `afterModel` runs only when the model call ends (`endModelCall`, `:287`). AG-UI then sends `lugos.discarded`, which is advisory: the client already showed the text.
- **There is no conversation.** `Agent.run` takes one input string (ADR 0006, section 10). AG-UI's `messages` is "the conversation so far", written by the client; folding it into the input would let a client forge assistant and tool content (`lugos-6wx`). `threadId` is chosen by the client and resumes may use any `threadId` (ADR 0006, section 5).
- **Standards keep conversation state on the server.** A2A's `contextId` lets an agent keep "conversational history" server-side and reject ids it does not accept. MCP 2026-07-28 removed protocol sessions: state lives in "explicit, server-minted handles", and a round-tripped `requestState` "MUST" be treated as attacker-controlled.
- **MCP 2026-07-28 defines form elicitation.** `ElicitRequestFormParams { mode?: "form"; message: string; requestedSchema: { $schema?: string; type: "object"; properties: { [key: string]: PrimitiveSchemaDefinition }; required?: string[] } }`, "a restricted subset of JSON Schema. Only top-level properties are allowed, without nesting". `PrimitiveSchemaDefinition` is `StringSchema | NumberSchema | BooleanSchema | EnumSchema`. The answer is `ElicitResult { action: "accept" | "decline" | "cancel"; content?: { [key: string]: string | number | boolean | string[] } }`, with `content` "only present when action is `accept` and mode was `form`". Servers "MUST NOT" use form mode for passwords, API keys, access tokens or payment credentials. In 2026-07-28 an elicitation is answered by retrying the request, the same pattern as a lugos interrupt answered by a resume.
- **The resume machinery exists.** Interrupts, approval records, the desk's claim by compare-and-set and the Elysia resume order (actor, lookups, `canAnswer`, `start`, writes, claim) are tested. But an approved answer can only carry an edited `input`, which replaces the model's input; a model could pre-fill an answer field and a plain "approved" would forge the user's answer.
- **A claim can be stranded** (`lugos-nhn`). The plugin claims a run in `desk.resumeOptions` (`elysia/src/runtime/plugin.ts:132`); if `agent.run` then throws (for example a per-run model with another id), the AG-UI handler answers 500 (`ag-ui/src/runtime/handler.ts:163-167`) and every later resume gets 409.
- **MCP binds an elicitation to its user.** Servers "MUST bind elicitation requests to the client and user identity" (`client/elicitation.mdx:597`). Today the plugin's `assign(interrupts)` receives neither the request nor the actor (`elysia/src/runtime/plugin.ts:38, 154-161`), and the actor is resolved only on resumes; any actor that `canAnswer` lets through could answer another user's question.

## Decisions

### 1. Tool choice and the end tool (`lugos-7yc`)

- **`AgentConfig.toolChoice?: ToolChoice`** (the existing `'auto' | 'none' | 'required' | { type: 'tool'; name }` of `ModelRequest`) sets the tool choice of every model request. Default `'auto'`, or `'required'` when `endOn` is set. The provider already maps every value (`provider-openai-compatible/src/mapping/request.ts:73`); it needs no change.
- **`AgentConfig.endOn?: string`** names the **end tool**. The decision lives in `transition()`:
  - **The end value is recorded only from a `returned` outcome** of the end tool, when `settleTool` (`core/src/domain/transition.ts:477-486`) receives it; a tool error arrives as a `coded` outcome and never counts. It is the **raw returned value**: for an edited call, the tool's value for the edited input, not the `{ editedInput, output }` wrapper the model receives. A value that `decidedResult` builds from a `beforeTool` or `afterTool` `guide` (`transition.ts:397-400`) is never an end value: the tool did not run, or its result was refused.
  - **`afterTool` decides last.** When `afterTool` returns anything but `proceed` for that call, the recorded end value is dropped; the result the model receives follows the decision, and the run does not end.
  - **The end value survives an interrupt.** It is kept in the run state and in `SerializedRunState` as an optional `endOutput: { value }` (wrapped, so that a JSON `null` value differs from its absence); the state stays version 1. A batch `[answer, a tool that needs approval]` therefore interrupts, resumes, settles the other call whatever its answer, and then ends with the recorded value.
  - When the batch is flushed and an end value is recorded, the run finishes with `end` and `output` equal to that value. When several calls of the end tool in one reply return values, the last kept one in the reply's order is the output.
  - Error and denied results of the end tool go back to the model like any other result; the model repairs them within `maxSteps`. When the end tool succeeds in the last step allowed by `maxSteps`, the run ends with `end`, not `max_steps`.
  - **What "validated" means.** The value is what the tool returned. A `defineTool` tool with an `output` schema (the reader's `answer`, with `a2uiPayload(catalog)`) validates it before returning, and an invalid value becomes an `output_invalid` error, which is not an end value. A core `Tool` has no output schema: its value is checked by nothing but the tool itself. The READMEs say an end tool should declare one.
  - `RunResult.output` and AG-UI's `RUN_FINISHED.result` already come from `run.finished.output`; they carry the card with no change.
  - Typing: with `endOn`, `defineAgent` returns `Agent<Context, JsonValue>`. Typing the output by the tool's output type would need a generic over the tools tuple, which no criterion needs.
- **Tool-only answer mode** is on exactly when `endOn` is set. In tool-only mode:
  - a complete reply with no tool call, once `afterModel` proceeded, is charged, is not added to the transcript and ends the run with **`run.error` code `tool_call_missing`**, like `model_incomplete`. lugos does not retry on its own, as for `output_invalid` (ADR 0002, section 7). A caller who wants another attempt guides the reply in an `afterModel` hook: the mechanism exists, the policy is the caller's;
  - text is **never emitted**: no `text.delta` event, whatever the reply holds. Text sent along with tool calls stays in the transcript, so the model sees its own words, but reaches no event. An omitted `streamText`, or `'held'`, resolves to this suppression; only an explicit `'live'` is refused.
- **Configuration errors** (`LugosConfigError` from `defineAgent`):
  - `toolChoice: 'required'` or a named choice without `endOn`: every reply would have to call a tool and nothing could end the run with `end`;
  - a named choice of another tool than the end tool, for the same reason;
  - `endOn` naming an unknown tool, `endOn` with `output`, `endOn` with `toolChoice: 'none'`;
  - an explicit `streamText: 'live'` with `endOn`.
- `endOn` with `toolChoice: 'auto'` is allowed: it keeps tool-only mode for providers that refuse `required` (vLLM without its tool parser answers 400), since the loop enforces it anyway.

### 2. Held text

- **`AgentConfig.streamText?: 'live' | 'held'`**, default `'live'` (today's behaviour) without `endOn`.
- With `'held'`, `receivePart` emits nothing for text parts; the reply's text accumulates as it already does, and the reply also keeps the `messageId` of its first `model-part` (`transition.ts:218-224`), which today only reaches the event. When the model call ends complete and `afterModel` proceeds (or no `afterModel` hook exists), **`transition()`** emits **one** `text.delta` with that `messageId` and the whole text, after the usage event and before the step's first `tool.call` event. After a `guide` or a `deny`, and for an incomplete reply, no `text.delta` is emitted at all. Event order is a decision, so it stays in the pure state machine; the shell only executes the `emit` command.
- Tool-only mode suppresses text entirely (section 1).
- AG-UI needs no change for the guarantee: a reply that emits no `text.delta` opens no `TEXT_MESSAGE_START`, and the mapping already emits no `lugos.discarded` when no message was opened. `lugos.discarded` stays for `'live'`. A `TOOL_CALL_START` then has no `parentMessageId`, which AG-UI allows.
- The name follows the roadmap's wording, "text held until `afterModel` decides"; `'after-model'` would read wrongly when no `afterModel` hook exists.

### 3. Conversations (`lugos-6wx`)

- **A `ConversationStore` port, type-only in `@lugos/core`** like `ApprovalStore` (ADR 0004), because its contract suite lives in `@lugos/testing`, which depends on the core only. Its unit is the **exchange**, one finished run's input and output, so that a load can never start with an assistant message or break the user/assistant alternation that some chat templates require:

  ```ts
  type ConversationExchange = {
    readonly runId: string
    readonly input: string
    readonly output: JsonValue
  }
  interface ConversationStore {
    load(conversationId: string, query: { readonly last: number }): Promise<readonly ConversationExchange[]>
    append(conversationId: string, exchange: ConversationExchange): Promise<void>
  }
  ```

  `load` returns the last `last` exchanges in append order, `[]` for an unknown id; ids are isolated from one another; one `append` is atomic (the exchange is stored whole or not at all).
- **What is stored:** for each run that ends with `end`, one exchange: the run's input text and its **output**: the text in text mode; with `output`, the parsed JSON answer that the schema accepted, taken **before** any transform the schema applies, so the stored value is always JSON-safe even when `run.finished.output` (typed `unknown`) is a transformed value; the end value with `endOn`. Nothing else: no tool calls, no tool results (a follow-up retrieves again, and the grounding guard accepts only passages retrieved in the same run), no instructions, no discarded replies, no decisions, no usage.
- **When:** runs that end `denied`, `aborted`, `max_steps`, `budget`, `interrupted` or with `run.error` append nothing. An interrupted run appends when a resumed execution of it ends with `end`.
- **How history reaches the model: only from the store, through the core.**
  - `RunOptions.conversation?: { readonly store: ConversationStore; readonly id?: string; readonly last?: number }`, `last` defaulting to **10 exchanges**.
  - Two new commands, decided by `transition()` and executed by the shell: `load-conversation` after `run.started` and before the first step of a **new** run, and `append-conversation` once the run's output is decided. **`load` never runs on a resume**: the restored transcript already holds the history.
  - **The append is the run's commit point.** `transition()` issues `append-conversation` once the run's output is decided. An abort that fires after it was issued but **before the shell starts it** is caught by the loop's generic check (`runtime/loop.ts:76`): the run ends `aborted` and nothing is stored. **Once the shell has started the append**, it awaits the store without racing the abort signal, unlike other commands (`runtime/loop.ts:118-131`), so an abort no longer changes the outcome: the store's answer alone decides between `run.finished end`, emitted after a successful append, and `run.error` code `conversation_failed`. A store that never settles keeps the run open: its timeout is the adapter's concern, as for any port.
  - A store that rejects ends the run with **`run.error` code `conversation_failed`**, a value: after a failed load no model call happens; after a failed append no `run.finished` is emitted, so neither the events nor the store hold the exchange.
  - Each loaded exchange becomes a `user` message (one text part) and an `assistant` message (one text part: a string output as is, any other output as its JSON text), placed after the system message and before the new input. Stored output is the run's own decided answer, so it is trusted as assistant content; stored input stays user content.
  - There is **no** `history: Message[]` option. The guarantee "client history never reaches the model as assistant or tool messages" is therefore structural: the only sources of assistant and tool messages are the run itself and the store.
- **The conversation id is the application's.**
  - A new run needs `conversation.id` (non-empty), else `LugosConfigError`. lugos never derives the id from AG-UI's `threadId`: the client chooses `threadId`, so keying by it alone would let a client read or extend another user's conversation by guessing it. The READMEs show the application deriving the id from its authenticated user and the thread, with an unambiguous encoding such as `JSON.stringify([user, threadId])`; lugos cannot enforce that.
  - **The id is carried in the run state**: `SerializedRunState` gains an optional `conversation: { id, input }` (the id and the run's input text). It stays version 1: older states, without the field, read as before.
  - **On a resume:** a conversation run resumed with `conversation: { store }` and no id appends under the stored id; one resumed without `conversation`, or with another id, throws `LugosConfigError`. A run **without** a conversation resumed with `conversation: { store }` ignores the store: no call is made.
- **Concurrency:** two runs of one conversation that overlap load the same history and append in the order they finish. Making `append` idempotent per `runId`, for a retried commit after a crash, is M5's (durable runs).
- **Bounds:** `last` bounds the load; the run's `maxInputTokens` still bounds every request, since history is part of it. The size of one exchange is the application's concern.
- **`@lugos/ag-ui`:** `AguiStart` gains `conversationId?: string`; `aguiHandler` gains `conversations?: ConversationStore`. A new run whose `start` returns a `conversationId` gets `conversation: { store, id }`; without one, nothing is loaded or appended, whatever the `threadId`. A resume always gets `conversation: { store }` and **never an id**: a `conversationId` returned by `start` with `resuming: true` is ignored. Client `messages` stay what ADR 0006, section 10, says: the `start` hook picks the input, and whatever it picks is user content.
- **`@lugos/elysia`:** `lugos({ conversations })` passes the store to every handler.
- **Memory implementation:** `memoryConversationStore` in `@lugos/testing`, next to `memoryVectorPort`, with `conversationStoreContract`. A durable adapter is the application's.

### 4. Elicitation: the `ask` tool (`lugos-9eh`)

- **One interrupt channel, a new request kind.** An elicitation is an approval request that carries what to ask; it uses the same records, queue, claim and resume path. A separate store was rejected (see *Alternatives*).
- **Core** (`@lugos/core`):
  - `Tool.elicitation?(input): Elicitation`, with `Elicitation = { readonly message: string; readonly requestedSchema: JsonObject }` (MCP's field names). A call to such a tool always interrupts, after `beforeTool` and whatever `needsApproval` says, unless its answer is being resumed. `beforeTool` can still deny or guide the question.
  - `ApprovalRequest.elicitation?: Elicitation` (the value the tool returned for the validated input), and `ApprovalRecord.elicitation?` stores it.
  - `ApprovalAnswer`'s approved form gains `content?: JsonValue`, and its denied form gains `action?: 'decline' | 'cancel'`, MCP's action. On resume with `content`, the shell runs the tool with `ToolContext.answer` set to it. **`ctx.answer` exists only on a resumed, approved elicitation call**: the model's input can never supply it. A denied elicitation gives the model the usual denied result, `{ code: 'denied', message: <reason> }`.
  - Resuming an elicitation request with `input`, or approved without `content`, and resuming any other request with `content` or `action`, throws `LugosConfigError` (a programming error of the caller; the Elysia plugin and the desk refuse it earlier).
  - The core does not read or validate `requestedSchema`: it is the tool's concern.
- **`askTool({ name?, description? })` in `@lugos/hitl`** (default name `ask`, effect `read`):
  - its input is MCP's `ElicitRequestFormParams`: `{ mode?: 'form', message, requestedSchema }` and no other key. `requestedSchema` must be `{ $schema?, type: 'object', properties, required? }` whose properties are each one of MCP's `StringSchema`, `NumberSchema`, `BooleanSchema` or the enum schemas (untitled and titled single-select, untitled and titled multi-select, legacy `enumNames`), with exactly MCP's keywords. Anything else (nesting, an array of objects, `$ref`, an unknown keyword or `format`, a pre-filled answer key) is an `input_invalid` result for the model, and nothing interrupts;
  - `elicitation(input)` returns `{ message, requestedSchema }`;
  - `execute` checks `ctx.answer` against `requestedSchema` and returns MCP's `ElicitResult` `{ action: 'accept', content }`. An answer that fails gives an `input_invalid` result: defence in depth for a store written without the desk;
  - its description and README say that, as MCP requires, a form must never ask for passwords, API keys, access tokens or payment credentials. lugos cannot detect such a request; the application words its instructions accordingly. MCP's `default` values let the model pre-fill a form; that is allowed, because the user reviews and submits it, and the README says so.
- **`checkElicitation(schema, content)`**, pure and dependency-free, exported from `@lugos/hitl`, because the desk, the tool and Elysia apply the same rule. `content` must be an object whose keys are properties of the schema, holding every `required` one, with no other key, and each value:
  - `string`: a string whose length, counted in Unicode code points as JSON Schema counts it, lies within `minLength` and `maxLength`. `format` is an annotation, as in JSON Schema 2020-12 by default: the client renders it, lugos does not check it;
  - `number`: a finite number within `minimum` and `maximum` (inclusive); `integer`: the same, and `Number.isInteger`;
  - `boolean`: a boolean;
  - single-select: one of the `enum` values or `oneOf` `const` values;
  - multi-select: an array of distinct allowed values whose length lies within `minItems` and `maxItems`;
  - no type coercion.
- **The question is bound to the user who was asked**, as MCP requires. This is a security mechanism of the channel, not a business policy:
  - `aguiHandler`'s `interrupts` hook receives, besides the events, the `AguiRequestContext` (`request`, `body`) of the AG-UI run whose execution raised them: the new run, or the resume that interrupted again.
  - The plugin resolves the **asker** with its `actor` hook on that request. If `actor` returns a `Response` or throws, the interrupts are not recorded and the run ends `RUN_ERROR interrupt_not_recorded` (fail closed). `assign(interrupts, { request, actor })` now receives both, so the application can also use them for approvals.
  - The desk's `record` takes `asker` and records each elicitation request with **`assignees: [asker]`**, whatever `assign` returned for the run's other requests. An elicitation recorded without `asker` throws `LugosConfigError`.
  - On a resume, an answer to an elicitation from an actor who is not among the record's assignees gets **403**, before `canAnswer` is consulted and even if `canAnswer` would consent; nothing is written or claimed.
  - Limit: the asker is the actor of the AG-UI request whose execution raised the question. When a reviewer's resume lets a run continue and the model then asks, the reviewer is asked. The READMEs say so.
- **Desk** (`@lugos/hitl`): `record` stores `elicitation`. An accepted answer `{ answer: 'approved', content }` is stored as status `approved` with `content` and `action: 'accept'`; a declined or cancelled one as status `denied` with `action` and the reason `declined` or `cancelled`. **`desk.answer` refuses** an approved elicitation answer whose `content` is missing or fails `checkElicitation`, and `content` or `action` on any other request, with `{ kind: 'invalid' }`; and an answer to an elicitation whose `actor` is not among the record's assignees with `{ kind: 'forbidden' }`. Either way it writes nothing, so neither guarantee depends on the plugin, which still answers 403 before `canAnswer`. Without the desk (the core alone has no actor), binding the answer to the asker is the application's job; the READMEs say so. "Same answer" also compares `content` and `action` (deep JSON equality). `approvalStoreContract` gains a case: a store keeps `elicitation`, `content` and `action`.
- **Decline and cancel keep MCP's action.** `{ action: 'decline' }` is stored as `action: 'decline'` with reason `declined`; `{ action: 'cancel' }` and AG-UI's `cancelled` status on an elicitation as `action: 'cancel'` with reason `cancelled`. The typed `action`, not the free-text reason, is what M6 maps back to an MCP `ElicitResult`; a reviewer's own denial reason can never be mistaken for it.
- **`@lugos/ag-ui`:** an elicitation request maps to `Interrupt { id: requestId, reason: 'elicitation', message: elicitation.message, toolCallId, responseSchema, expiresAt }`, with `metadata.lugos.effect` as for other tool requests and `metadata.lugos.requestedSchema` holding the bare form. AG-UI defines `responseSchema` as "a JSON Schema describing the answer this interrupt expects", and the answer is the resume payload, so **`responseSchema` describes the whole `ElicitResult`**, and a generic client that builds a payload from it sends what lugos accepts:

  ```json
  { "oneOf": [
    { "type": "object", "properties": { "action": { "const": "accept" }, "content": <requestedSchema> },
      "required": ["action", "content"], "additionalProperties": false },
    { "type": "object", "properties": { "action": { "enum": ["decline", "cancel"] } },
      "required": ["action"], "additionalProperties": false } ] }
  ```

  `responseSchema` is part of `@ag-ui/core` 1.0.5; ADR 0006 deferred it, this ADR adds it.
- **`@lugos/elysia`:** for an elicitation record, a `resolved` payload must be an `ElicitResult` as the `responseSchema` above describes; `content` is checked with `checkElicitation`. A bare `content` object, an invalid `content`, an approval payload (`{ answer }`) on an elicitation record and an `ElicitResult` on an approval record give **400 before anything is written or claimed**, in `planResume`, step 3 of the resume order; the assignee check (403) follows, then `canAnswer` with the planned answer. `planResume`'s `contradicts` compares `content` and `action`, and `requestOf` (`elysia/src/domain/resume.ts:65-72, 112-123`) rebuilds `elicitation`, so a pending elicitation is listed again as an elicitation, not a tool approval.
- **The answer comes only through a resume.** There is no answer route; the run ends `interrupted`, and a resume runs the `ask` call with its answer, then the model continues.

### 5. Evaluation reports (`evals`)

- `readCases(text)`: JSONL cases, one JSON object per line, in file order; blank lines are skipped; a line that is not a JSON object, has no string `id` or repeats an `id` throws `LugosConfigError` naming the line.
- `formatReport(report)`: a deterministic Markdown rendering of a `GoldenSetReport`: scorers by name (code-unit order, so the order in which a report's keys were inserted does not matter), cases in the report's order, means with three decimals, not-scored counts apart, no time and no environment value.
- `checkThresholds(report, { [scorer]: minimum })`: per scorer, pass or fail with the mean and the minimum. Not-scored cases never count as 0; a scorer with no scored case fails ("no scored case"); a threshold for an unknown scorer throws `LugosConfigError`. The function returns values; making CI fail is the caller's script.
- **The LLM-judge scorer is deferred.** A scorer is already an asynchronous function (`defineScorer`), so a caller writes a judge today over its own `ModelPort`; no M4 criterion needs a packaged one, and with it `evals` would exceed its 400-line target (estimate about 405). It returns when a criterion asks for it. The roadmap row is amended accordingly.

### 6. Review leftovers

- **`lugos-hxd`:** `isToolError` (defined at `core/src/domain/tool-call.ts:49`) is exported from `@lugos/core`; `@lugos/tools` uses it instead of its own symbol-key test (`tools/src/runtime/define-tool.ts:110-121`).
- **`lugos-lbm`:** with `endOn: 'answer'`, the reader's card is `RunResult.output`, so its cited accessor reads the output and `scoredOnSurfaces` goes away. `CitedAccessor` does not change: the issue is closed by section 1, with no evals API change.
- **`lugos-1n9`:** `openAICompatible({ maxTokensField?: 'max_tokens' | 'max_completion_tokens' })`, default `'max_tokens'`, the field that carries the request's `maxOutputTokens` (`mapping/request.ts:83`). Changing the default needs a live check (*Pending maintainer decisions*, Q1).
- **`lugos-nhn`, the part that is not M5's:** a run whose `agent.run` throws after its claim is released.
  - `AguiResume` gains `release?: () => Awaitable<void>`; `aguiHandler` calls it when `agent.run` throws on a resume, before answering 500, and never otherwise.
  - The desk gains `release(runId, version)`: when the stored run is still claimed at the version it claimed, it saves the same state again through `saveRun`, which stores it unclaimed under a new version. **No `ApprovalStore` change.** The plugin's resume hook passes it.
  - The answers stay written; a second resume with the same answers is accepted (the desk returns the same records) and claims the run.
  - **Deferred to M5** (its exit criterion "a stranded claim expires"): leases and expiry of claims taken by a process that died, and a deadline signal for detached resumed runs. The READMEs document the double-execution risk of a run claimed by a process that dies mid-run until then.

### 7. Where the code lives, dependencies and size

| Package | Change | Non-test lines now | Estimate | Target |
|---|---|---|---|---|
| `core` | sections 1 to 4 and `isToolError` | 1,555 | ≈ 1,720 (+150 to +180) | 2,000; **growth capped at 230 lines** (raised from 180 during T2c, decisions 13:30): a task that would pass it stops and reports |
| `testing` | `conversationStoreContract`, `memoryConversationStore`, one `approvalStoreContract` case | 1,000 | ≈ 1,100 | **1,200** (raised from 1,100) |
| `hitl` | `askTool`, `checkElicitation`, desk fields, `asker`, `release` | 304 | ≈ 440 | 700 |
| `ag-ui` | `conversations`, `conversationId`, `release`, the request context of `interrupts`, elicitation interrupt | 481 | ≈ 535 | 600 |
| `elysia` | `conversations`, elicitation payloads, asker binding, `release` wiring | 264 | ≈ 335 | 400 |
| `evals` | `readCases`, `formatReport`, `checkThresholds` | 271 | ≈ 360 | 400 |
| `provider-openai-compatible` | `maxTokensField` | 672 | ≈ 680 | 800 |
| `tools` | uses `isToolError` | 174 | ≈ 165 | 500 |

- Counts are non-test code lines measured on 2026-11-30 with `scripts/lib/size.ts#countCodeLines` over `src/**`, after G4. The core estimate covers `toolChoice`, `endOn` and its state field, held text, two commands with their inputs and the commit point, the elicitation fields and the configuration checks.
- The `testing` target rises to 1,200 because that package holds one contract suite per port (ADR 0004) and M4 adds a port; it already stands at 1,000. The coordinator changes `scripts/lib/size.ts` in the specification task (T1), as a recorded design change.
- **No new runtime or development dependency, and no `dependency-graph.json` change:** `ag-ui` imports the store type from the core; `elysia` already depends on `hitl` (for `checkElicitation`) and `ag-ui`; `testing` depends on the core only. If a task finds it needs a dependency or an edge, it stops and reports.
- The examples change: `examples/reader-conversation` uses `endOn: 'answer'`, a memory conversation store and `askTool`. Its **synthetic** cassettes (FR-NET1) are **generated fixtures**, written by `write-cassettes.ts` in the provider's wire format, never recorded from a provider. Regenerating them offline because the requests change (`tool_choice`, two model calls instead of three) is covered by the M3 approval of synthetic cassettes (decisions, 03:00 on 2026-11-30); it is not a re-recording, needs no live call and no new maintainer acknowledgement, and is logged in [decisions.md](../context/decisions.md). The `golden-live` harness follows the example.

### 8. Assumptions decided under the clarification rule

Each is reversible and recorded here because a specialist could decide it from the sources and practice:

1. **End tool as the answer** (`endOn`) rather than a synthetic `final_answer` tool built from `output`: the application already owns its answer tool (A2UI `answer`), and a hidden tool is magic.
2. **`tool_call_missing` is a failure, not a retry**, consistent with `output_invalid` and `model_incomplete`; retries are a caller's `afterModel` guide.
3. **Tool-only mode is tied to `endOn`**, and a forced tool choice without an end tool is refused, because such a run could only end by a limit.
4. **The end value comes only from a returned value that `afterTool` let through**, and travels in the serialized state; guided values are never answers.
5. **Several end values in one batch:** the last kept one in the reply's order wins.
6. **Held text emits one `text.delta`** with the whole text rather than replaying the original deltas: same content for the client, fewer events, and no ordering question.
7. **History lives behind a core-owned store port** (C1) rather than a `history` option filled by the AG-UI handler (C2, which would hold criterion 4 by convention only) or sealed client state (C3, key management and client-side growth).
8. **Only input and output are stored, as exchanges**, not tool results: a follow-up retrieves again under the mandatory filter, which keeps the grounding guard's rule ("retrieved in this run") intact, and history always alternates.
9. **`last` defaults to 10 exchanges**: a bound, not a policy; the application sets its own.
10. **The append is a commit point that an abort cannot interrupt once started**: before the shell starts it, an abort still ends the run `aborted` with nothing stored (the loop keeps one generic check); after, only the store's answer decides, so FR-CV2's "aborted appends nothing" stays exact.
11. **Elicitation reuses the approval channel** (E2) rather than reusing approvals unchanged (E1: the answer would replace the model's input and could be pre-filled by the model) or a separate store (E3: a duplicate desk, claim and 404/409 rules).
12. **An elicitation is bound to the actor of the request that raised it**, enforced by the plugin (403) rather than left to `canAnswer`, because MCP makes the binding a "MUST".
13. **`responseSchema` describes the whole `ElicitResult`** rather than accepting a bare `content` payload, so a generic AG-UI client builds the payload lugos accepts and decline and cancel stay expressible.
14. **Decline and cancel are denied answers that keep MCP's `action`** in a typed field, with reasons `declined` and `cancelled` for the model.
15. **`format` is an annotation** in `checkElicitation`, as JSON Schema 2020-12 treats it by default; lengths count code points.
16. **The memory conversation store lives in `@lugos/testing`**, like `memoryVectorPort`; the `testing` target rises to 1,200 rather than spreading test fixtures into product packages.
17. **The LLM judge is deferred** rather than raising the `evals` target (section 5).
18. **Leases, resume deadlines and idempotent appends stay in M5**; M4 releases a claim only when `agent.run` throws.
19. **The reader example switches to tool-only mode**, because guarding its answer channel is the example's purpose.

## Alternatives rejected

| Alternative | Why not |
|---|---|
| `toolChoice` alone, trusting the provider | Providers ignore or reject it (vLLM, some Mistral models); a text reply would still end the run, so exit criterion 1 would depend on the provider |
| A synthetic `final_answer` tool built from `output` | A hidden tool the application did not define; it conflicts with the application's own answer tool |
| Ending on any value result of the end tool | A `guide` produces a value result holding the feedback; a run would end with that text as its answer, unchecked |
| Silently retrying a text-only reply | A policy inside lugos, unbounded unless another knob is added; `afterModel` guide already gives the caller that choice |
| Held text as a middleware or in the AG-UI mapping | Events are emitted by the pure core before hooks run, so a middleware cannot hold them; buffering in AG-UI would leave every other consumer of events (logs, other interfaces) seeing the text, and results must derive from events |
| `RunOptions.history: Message[]` | Any `start` hook could pass client messages as assistant content; the guarantee would rest on convention |
| Sealed or encrypted state round-tripped through the client | Needs key management and cryptographic policy in lugos; history still grows on the client; MCP treats such state as attacker-controlled |
| Keying conversations by `threadId` | The client chooses it; another user's conversation could be read or extended by guessing it |
| A store of single entries counted one by one | A load could start with an assistant message, which some chat templates reject |
| An abortable append | An append can commit while the run ends `aborted`, so the store would hold an exchange for a run that reports no answer |
| Storing tool results in the conversation | Lets an old retrieval answer a new question outside the current mandatory filter, and grows history fast |
| `ask` as a plain approval whose edited `input` carries the answer | The answer would replace the model's input, be wrapped as `{ editedInput, output }`, and the model could pre-fill it |
| A separate elicitation store and route | Duplicates the desk, the claim and the 404/409 rules; answers must come only through a resume |
| Leaving the asker check to `canAnswer` | MCP makes the binding a "MUST"; a permissive `canAnswer` would let one user answer another's question |
| `responseSchema` equal to `requestedSchema`, or a bare `content` payload accepted as `accept` | The first makes a generic client send a payload lugos refuses; the second leaves no way to express decline or cancel in the same schema |
| Decline and cancel as a free-text reason only | M6 could not map them back to MCP, and a reviewer's own reason could read as one |
| MCP URL-mode elicitation | Out of scope: the roadmap names form elicitation, and URL mode sends the user outside the conversation |
| Raising the `evals` target for an LLM judge | No criterion needs a packaged judge; a caller writes one with `defineScorer` |
| An `ApprovalStore.releaseRun` port method | `saveRun` already stores a state unclaimed under a new version; a port change would break every third-party store for nothing |

## Pending maintainer decisions

- **Q1 (`lugos-1n9`).** Approve one live session against Scaleway, with the maintainer's key in his own terminal, to see whether `max_completion_tokens` is honoured and whether `tool_choice: "required"` is enforced?
  - Default meanwhile: `maxTokensField` ships with `'max_tokens'` as its default, and tool-only mode is enforced by the loop whatever the provider does. No exit criterion depends on the live session.
- **Q2 (timing of the M3 live recording, T10 of M3).** The golden-set recording approved at 08:01 goes through the reader example. Recorded before the example switches to tool-only mode (M4 task T10), its cassettes would hold the old requests and need a second paid session.
  - Recommended: record after M4's T10.

## Consequences

- **Public API changes** (API snapshots, READMEs and changesets in the same change; minor versions during 0.x):
  - `@lugos/core`: `AgentConfig.toolChoice`, `endOn`, `streamText`; `RunOptions.conversation`; `ConversationStore` and `ConversationExchange`; `Tool.elicitation`, `Elicitation`, `ToolContext.answer`; `ApprovalRequest.elicitation`, `ApprovalAnswer` approved `content` and denied `action`, `ApprovalRecord.elicitation`, `content` and `action`, `ApprovalUpdate.content` and `action`; `SerializedRunState.conversation` and `endOutput` (optional, version 1); `run.error` codes `tool_call_missing` and `conversation_failed`; `isToolError`;
  - `@lugos/testing`: `conversationStoreContract`, `memoryConversationStore`, and a new `approvalStoreContract` case, **breaking for third-party approval stores**, which must keep the three new fields;
  - `@lugos/hitl`: `askTool`, `checkElicitation`, `RecordOptions.asker`, `{ kind: 'invalid' }` and `{ kind: 'forbidden' }` from `answer`, the desk's `release`;
  - `@lugos/ag-ui`: `conversations`, `AguiStart.conversationId`, `AguiResume.release`, the request context passed to `interrupts`, the elicitation interrupt;
  - `@lugos/elysia`: `conversations`, `assign`'s second argument, elicitation resume payloads, the asker check;
  - `@lugos/evals`: `readCases`, `formatReport`, `checkThresholds`;
  - `@lugos/provider-openai-compatible`: `maxTokensField`.
- **Behaviour changes for existing callers:** none by default (`toolChoice` `'auto'`, `streamText` `'live'`, no conversation). The new-run path of the plugin now calls `actor` when a run interrupts. The reader example changes behaviour on purpose.
- **Trust boundaries:**
  - **The answer** a client should render is `RUN_FINISHED.result` (the end value) or an activity the application builds from a validated tool result. The end tool's **input** still streams as `TOOL_CALL_ARGS` when its tool call starts, before input validation, the output check and `afterTool`, exactly as the model sent it; a client must never render it as an answer. The end value is checked by the tool's own output schema when it has one (section 1), by nothing else.
  - **The `ask` message**, titles and descriptions are model text shown to the user. A closed answer channel also guards `ask` with a `beforeTool` hook (for example, refusing messages outside the application's allowed wording); lugos ships none.
  - Text in tool-only mode reaches no event; held text reaches events only after `afterModel`.
  - Assistant and tool messages come only from the run and the store; the conversation id is the application's and travels in the server-side run state.
  - An elicitation answer is bound to the asker by the desk (`{ kind: 'forbidden' }`) and the plugin (403), validated before anything is written, and reaches the tool only through a resume.
- **Deferred:** the LLM-judge scorer; leases, claim expiry, resume deadlines and idempotent appends (M5); MCP URL-mode elicitation; client-side message snapshots; the default of `maxTokensField` (Q1).
- **Risks:**
  - A provider that ignores `tool_choice` turns text replies into `tool_call_missing` unless the caller adds a guide; the READMEs say so.
  - Stored outputs are JSON text in the history; a large card per exchange costs input tokens, bounded by `last` and `maxInputTokens`.
  - A conversation store that never settles holds its run open after the commit point.
  - Third-party approval stores must keep the new fields before upgrading (changeset).
  - The core budget is tight (cap of 230 lines, raised from 180 during T2c); the core owner stops and reports before passing it.
  - The `testing` package stays close to its target; the next port contract (M5's run store) will need the same discussion.
