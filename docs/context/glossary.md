# Glossary

Each term has one meaning. Code, tests, events and documentation use these words and no synonyms ([ADR 0003](../decisions/0003-code-and-test-architecture.md), section 3).

| Term | Meaning | Not to be confused with |
|---|---|---|
| **Agent** | An immutable definition returned by `defineAgent`: a model, tools, middleware, a budget and an optional output schema. It holds no run state. | A run |
| **Run** | One execution of an agent, identified by its `runId`. An interrupted run that is resumed is the **same run**: it keeps its `runId`, and each execution emits its own `run.started` and terminal event. | A step |
| **Step** | One model call within a run, with the tool calls its reply triggers. `maxSteps` counts steps, including a step whose reply a `guide` decision discarded. Hook contexts are `StepContext`. | A tool call |
| **Model call** | One `ModelPort.stream` invocation. A step has exactly one. Always written in full, never shortened to *call*. | A tool call |
| **Turn** | One scripted reply in a `fakeModel` script or a test model. Each step consumes one turn. The word is used only for scripts. | A step |
| **Tool call** | One request by the model to run a tool, identified by its `callId`. Several tool calls returned in one reply form a **batch**. Always written in full. | A model call |
| **Tool result** | The answer to one tool call, sent back to the model: a value, an error or a denial. Always untrusted content. | — |
| **Effect** | What a tool does to the world: `read`, `write` or `external`. | A command |
| **Hook** | A point where middleware is consulted: `beforeModel`, `afterModel`, `beforeTool`, `afterTool`. | — |
| **Decision** | What a hook returns: `proceed`, `deny`, `guide` or `interrupt`. | — |
| **Interrupt** | A pause of a run that waits for an outside answer, usually an approval. The run ends with `interrupted` and carries its serialized state. | An abort |
| **Abort** | A cancellation by the caller through an `AbortSignal`. The run ends with `aborted`. | An interrupt |
| **Resume** | Starting a run again from a serialized state, with answers to its pending approvals. | A retry |
| **Approvals** | The answers supplied on resume, by interrupt request id: `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`. | — |
| **Answer** | A human's response to an approval request: approved (possibly with an edited input) or denied (possibly with a reason). | A middleware decision |
| **Approval request status** | `pending`, then exactly one of `approved`, `edited`, `denied` or `expired`. Terminal statuses never change. *Denied*, never *rejected*. | — |
| **Assignee** | Who may answer an approval request. The application decides who that is. | — |
| **Actor** | Who acts on an approval request, as the application identifies them: the Elysia plugin's `actor` hook resolves it from the HTTP request, and an answer records it as `answeredBy`. | An assignee |
| **Approval store** | The port that persists approval requests and the latest state of their runs. | — |
| **Approval desk** | The object `createApprovals` returns: it records, answers, queues and resumes approval requests over an approval store. | The approval store |
| **Time to live** | `ttlMs`: how long a request stays answerable. From its `expiresAt` on, a pending request reads as `expired`; no timer is involved. | — |
| **Queue** | An assignee's pending approval requests, by creation time. | — |
| **Claim** | Taking the right to resume a run, by compare-and-set, so that it resumes once. | — |
| **Retry** | Repeating a failed HTTP request inside a provider. The agent loop never retries. | A resume |
| **Budget** | The limits of one run: `maxSteps`, and optionally input tokens and output tokens. Token limits are checked before each model call against the usage counted so far; a reply that reports more than its bound can overrun them once. Budgets are a mechanism: lugos computes no money, and a cost cap or quota is the caller's policy in a `beforeModel` hook. | A quota |
| **Usage** | Tokens consumed (`inputTokens`, `outputTokens`), either by one model call (the `usage` event) or summed over a run (`RunResult.usage`, and `StepContext.usage` so far). It is marked `estimated` when any count was not reported, or was not a non-negative integer, and its worst case was charged instead; a sum is estimated when any of its terms is. | Cost |
| **Quota** | A caller's policy that limits a run by its usage, for example a cost cap computed with the caller's own prices. It lives in a `beforeModel` hook that denies the model call; lugos ships none. | A budget |
| ~~**Cost**~~ | Removed on 2026-11-30 ([ADR 0002, amendment of 2026-11-30](../decisions/0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)): lugos computes no money. Money is the caller's, computed from usage. | Usage |
| ~~**Price table**~~ | Removed on 2026-11-30 ([ADR 0002, amendment of 2026-11-30](../decisions/0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)): prices are the caller's. | — |
| **Stop reason** | Why a run finished: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`. A failure ends with `run.error` instead. | — |
| **Port** | An interface owned by the core, which adapters implement. | An adapter |
| **Adapter** | A caller-constructed implementation of a port, for example the OpenAI-compatible provider. | A port |
| **Input** (of the state machine) | A fact fed to `transition`: something that happened. | User input |
| **Command** | A request from `transition` to the shell: emit an event, call the model, run tools, consult a hook, finish. | The effect of a tool |
| **Shell** | The imperative code that executes state-machine commands and feeds their outcomes back as inputs. | — |
| **Credential** | A secret or token that authenticates a model call. Only the caller supplies it, through a callback or a per-run model; lugos never stores it. | — |
| **Tool error** | A coded error result `{ code, message }`: `input_invalid`, `output_invalid`, `tool_timeout`, `tool_failed`, `unknown_tool` or `denied`. A tool produces one by returning `toolError(code, message)`. | A `run.error` |
| **Document** | A unit of content the application indexes, identified by `documentId`. | — |
| **Chunk** | A piece of a document produced by the chunker and embedded on its own. | A passage |
| **Fingerprint** | The SHA-256 of a document's normalized text, its metadata (canonical JSON), the chunker options and the embedding model id. Unchanged fingerprint, no re-embedding. | — |
| **Heading path** | The titles of the Markdown headings a chunk sits under, outermost first. Stored in the chunk's metadata as `headingPath`. | — |
| **Passage** | A chunk returned by retrieval to the model, with its `similarity` and `source`. Also what a citation points to. | The run's *context* value |
| **Similarity** | How close a passage is to the query; higher is better. | A scorer's *score* |
| **Filter clause** | Equality conditions on metadata keys. A **filter** is a list of clauses that must all hold. | — |
| **Mandatory filter** | The filter a retriever always applies, which no caller or model filter can remove or override. | — |
| **Retriever** | Embeds a query, queries the vector port, enforces the mandatory filter and the similarity threshold. | — |
| **Abstention** | The result of retrieval or of an agent when nothing relevant enough was found: `abstain: true`. | A denial |
| **Scorer** | A function that scores one run of a case in [0, 1], or reports it as not scored. | — |
| **Not scored** | A scorer result that says the case could not be scored. Never counted as 0. | A score of 0 |
| **Golden set** | A fixed list of cases (questions with expectations) run to measure an agent. | — |
| **Cassette** | A recorded HTTP exchange replayed in tests, with secrets redacted. | — |
| **Contract suite** | A runner-agnostic list of test cases that any implementation of a port must pass. | — |
| **Request reason** | Why an approval request was raised: the text the runtime or a middleware gives, stored as `requestReason` on the record ([ADR 0006](../decisions/0006-protocols-and-elysia.md), section 9). | The reason of a denied answer (`reason`) |
| **Grounding guard** | The `groundedCitations` middleware: it guides the model when a reply cites a passage id that was not retrieved in the same run. | The mandatory filter |
| **Incomplete reply** | A model reply whose stream ends with the finish reason `length`, `content-filter`, `error` or `interrupted`, or with no finish part. Its usage is charged, it is not added to the transcript, no tool runs, and the run ends with `run.error` code `model_incomplete`. | A discarded reply |
| **Discarded reply** | A model reply that an `afterModel` `guide` or `deny` decision throws away. With live text it was already streamed, so the AG-UI stream follows the decision with `CUSTOM { name: 'lugos.discarded', value: { messageId } }`. With held text nothing of it was streamed, so there is nothing to discard. | A denied tool call |
| **AG-UI run** | One AG-UI request and its event stream, identified by the `runId` the client chooses. Resuming an interrupted run is a new AG-UI run of the **same** lugos run; a resumed run is detached from the client and finishes even if the client leaves. | A run |
| **Interrupt outcome** | The end of an AG-UI run that waits for answers: `RUN_FINISHED` listing one AG-UI interrupt per pending approval request, whose `id` is the `requestId`. | An abort |
| **Resume entry** | One answer in the `resume` list of an AG-UI request: an `interruptId`, which is a `requestId`, with status `resolved` and a payload, or status `cancelled`, which answers denied with the reason `cancelled` (for an elicitation, with the action `cancel`). For an approval request the payload is `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`; for an elicitation it is an MCP `ElicitResult`: `{ action: 'accept', content }`, `{ action: 'decline' }` or `{ action: 'cancel' }`. | The core's approvals |
| **Start hook** | The application's function that turns an AG-UI request into a run's input, context and per-run model, or refuses it with an HTTP response. | A middleware hook |
| **Activity** | A piece of interface attached to an AG-UI run (`ACTIVITY_SNAPSHOT`), produced by the caller's `activities` function from an event; in M3, an A2UI surface. | A text message |
| **A2UI message** | One agent-to-renderer message of A2UI v1.0, such as `createSurface`. A **payload** is a list of them, carried as `{ a2ui_operations }`; in M3 it holds exactly one `createSurface`. | An agent event |
| **Surface** | One rendered A2UI interface, identified by its `surfaceId`: a flat list of components with exactly one root `root`. | A component |
| **Closed catalogue** | The application's A2UI catalogue, read with `readCatalog`: the only components, properties and functions a surface may use. Anything it does not declare is refused. | The basic catalogue of A2UI |
| **Integrity rules** | The checks a surface must pass beyond its schema: one root, unique identifier-shaped ids, resolved references, everything reachable from the root, no cycle, allowed parents and children. | Schema validation |
| **Block** | A unit of an answer that the application defines and the model fills, such as `AnswerCard` or `Citation`. A pure **render** function compiles blocks into an A2UI payload. | A component |
| **Approval surface** | An A2UI surface rendered from an approval record, through which a reviewer approves, edits or denies the request; its actions map to resume entries. In M3 it is part of the `summary-to-validate` example, not of a package. | The approval desk |
| **Oracle** | A reference implementation used only in tests to judge lugos's output, never shipped: `@ag-ui/client` for AG-UI streams, `@a2ui/agent` for A2UI payloads. | A contract suite |
| **Tool choice** | What every model request of an agent says about tools: `auto` (text or tool calls), `none`, `required` (at least one tool call) or one named tool. Set by `AgentConfig.toolChoice`; the provider may ignore it, so lugos never relies on it alone ([ADR 0007](../decisions/0007-trusted-conversation.md), section 1). | Tool-only answer mode |
| **End tool** | The tool named by `AgentConfig.endOn`. When one of its tool calls runs and returns a value that `afterTool` lets through, the run ends with `end` and that value, as the tool returned it, is the run's output. Its errors, its denials and any value a `guide` produced go back to the model like any tool result. | A tool that needs approval |
| **Tool-only answer mode** | The mode of an agent with an end tool: the run answers only through the end tool. A complete reply without a tool call ends the run with `run.error` code `tool_call_missing`, and the reply's text never reaches an event. | Tool choice |
| **Held text** | `streamText: 'held'`: a reply's text is emitted as one `text.delta` only after the model call ended complete and `afterModel` proceeded; a guided, denied or incomplete reply emits none. The default, **live text**, emits each delta as it arrives. | A discarded reply |
| **Conversation** | The exchanges that an application keeps on its server under one conversation id, in order: one per run that ended with `end`. A follow-up run sees them as earlier `user` and `assistant` messages. Never the history a client sends. | A run's transcript |
| **Exchange** | One entry of a conversation: a run's `runId`, its input text and its output (JSON data: with an output schema, the parsed answer before any transform). A run appends one exchange when it ends with `end`. The append is the run's commit point: once the shell has started it, an abort no longer changes the outcome, and the store's answer decides between `end` and `conversation_failed`. | A message |
| **Conversation id** | The application's key for a conversation, returned by its start hook; lugos never derives it from the client's `threadId`. Carried in the run state, so a resume appends to the right conversation. | AG-UI `threadId` |
| **Conversation store** | The port that keeps conversations: `load` returns the last `last` exchanges of a conversation id, `append` adds one exchange atomically. The only source of earlier assistant messages in a run. | The approval store |
| **Elicitation** | A question the agent asks the user through a tool, with a message and a form schema (MCP 2026-07-28 form elicitation: `message`, `requestedSchema`). The run ends `interrupted` with an elicitation request assigned to its asker; the answer, `{ action: 'accept', content }`, `decline` or `cancel`, comes only through a resume, and the record keeps that `action`. | An approval |
| **Asker** | The actor of the AG-UI request whose execution raised an elicitation, resolved by the Elysia plugin. The approval desk records the elicitation with the asker as its only assignee and refuses an answer from any other actor (`{ kind: 'forbidden' }`); the plugin answers such a resume with 403. With the core alone there is no actor, and binding the answer is the application's job. | An assignee |
| **Ask tool** | `askTool()` from `@lugos/hitl`, default name `ask`: the tool through which the model raises an elicitation. Its input is MCP's form request; its result, after a resume, is `{ action: 'accept', content }`, checked against the requested schema. | A tool that needs approval |
| **Release** | Giving back the claim of a run whose resumed execution could not start, so that a later resume can claim it. | Claim expiry (M5) |
| **Threshold** | A minimum mean score per scorer that `checkThresholds` checks on a report; a scorer with no scored case fails it. | A budget limit |
