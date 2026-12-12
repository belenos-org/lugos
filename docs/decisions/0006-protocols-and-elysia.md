# ADR 0006 — AG-UI, A2UI and the Elysia plugin (M3)

- **Status:** Accepted by the agent under the delegation on 2026-11-30 at 03:00, after an independent review (verdict "revise": B1 to B3, I1 to I11 and minor points) and a delta check (verdict "approve with changes": N1 to N4 and minor points, all applied). Proposed the same day.
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33), after an independent review. Three questions are left to the maintainer (see *Pending maintainer decisions*); every decision below works with the recommended default.
- **Sources:**
  - [README](../../README.md) sections `@lugos/protocols` and `@lugos/elysia`;
  - [requirements](../context/requirements.md) (U1, U2, hard constraints) and [design](../context/design.md) (invariants 3, 6 and 7);
  - [M3 specification](../context/plan.md#m3--specification);
  - M3 research of 2026-11-30 (two independent research passes), with probes in the pinned Bun 1.4.5 and Node 22 images: `@ag-ui/core`, `@ag-ui/encoder`, `@ag-ui/client` 1.0.5, `elysia` 1.4.32, `@a2ui/agent` 0.2.1, a Nuxt 4.7.0 install; the AG-UI 1.0 and A2UI v1.0 specifications;
  - Beads `lugos-9rz` and `lugos-hxd`.

## Context

M3 makes lugos usable by the first consumer: a reader conversation answered from published articles, shown as generated interface blocks (U1), and summaries validated by the editor (U2). The front ends speak AG-UI (streaming) and A2UI (generated interfaces); the back end is Elysia on Bun.

The research found:

- **AG-UI 1.0 is frozen** (protocol `"1.0"`, packages 1.0.5). `@ag-ui/core` has no dependency, its main entry does not load `zod` (an optional peer), and its `EventType` enum is a runtime value. Interrupts and resume are official: an interrupted run is closed, and resuming is a **new** AG-UI run with a new `runId` whose `resume` entries answer every interrupt.
- **`@ag-ui/encoder` is heavy for one line of work.** SSE encoding is `data: <JSON>\n\n`, but the package pulls `@ag-ui/proto`, `zod`, `@bufbuild/protobuf` (2.9 MB) and `@protobuf-ts/protoc`, a `protoc` downloader.
- **`@ag-ui/client` checks what a front end will accept.** Its `HttpAgent` validates every event and the sequence (first `RUN_STARTED`, no `RUN_FINISHED` while a message, tool call or step is open, nothing after a terminal event), tracks pending interrupts and builds resume entries. With `fetch` set to an Elysia app's `handle`, it runs fully in process on Bun and Node with the global `fetch` denied. It **refuses** to send a resume that does not cover every pending interrupt, one naming an unknown interrupt while others are pending, and one for an interrupt whose `expiresAt` has passed, compared with the real `Date.now()`.
- **Elysia 1.4.32** (MIT) propagates a client abort to `request.signal` over a real socket, for both an `sse()` generator and a raw `ReadableStream` response, and does not cut a silent stream after 12 s. In process (`app.handle`), the abort fires `request.signal` but does not cancel the body stream. `2.0.0-rc.6` is out.
- **Nuxt cannot enter the tree.** A Nuxt 4.7.0 install brings 410 packages with 14 licence violations (`lightningcss` MPL-2.0, `caniuse-lite` CC-BY-4.0, BlueOak-1.0.0 for `glob`, `minimatch`, `lru-cache` and `tar`, CC0 for `@speed-highlight/core`) and `@vercel/nft`, which the deny-list refuses.
- **A2UI v1.0 is current** (stable since 2026-11-06; v0.8 is deprecated). A catalogue is a JSON Schema document whose `catalogId` is an arbitrary string. Validity needs **integrity rules** that JSON Schema cannot express: exactly one root `root`, unique ids, ids that are UAX #31 identifiers, references that resolve, every component reachable from the root, no cycle, and allowed parents and children. A generic JSON Schema validator accepts a missing root, a dangling reference, a duplicate or hyphenated id and an excluded parent. The common types document defines 21 types; the basic catalogue references 11 of them.
- **`@a2ui/agent` 0.2.1** (Apache-2.0) validates correctly on every probed case, but importing it defines globals (`customElements`, `lit*`), which breaks invariant 7, it throws instead of returning values, it weighs about 41 MB with its dependencies, and it is a 0.x release.
- **Gaps in lugos:**
  - G1: `Agent.run` takes one input string, with no message history;
  - G2: an agent with an `output` schema streams its raw JSON as text;
  - G3: a reply that an `afterModel` hook discards was already streamed;
  - G4: AG-UI has no cost field;
  - G5: an approval request carries neither the tool's effect nor, in its record, its own reason (`lugos-9rz`);
  - G6: a resumed lugos run keeps its `runId`, while AG-UI gives it a new one;
  - a model can cite a passage it never retrieved, and chunk ids are guessable (`${documentId}#${index}`).

## Decisions

### 1. Three flat packages

- **`packages/ag-ui` (`@lugos/ag-ui`), `packages/a2ui` (`@lugos/a2ui`) and `packages/elysia` (`@lugos/elysia`).** This **supersedes** the nested `packages/protocols/*` layout that ADR 0001, section 2, left to this ADR.
  - Reason: every repository script assumes one level under `packages/`: the workspace glob, `build.ts`, `check-deps`, `check-api`, the size report (targets keyed by directory), `check-criteria`, the cassette scan and the typecheck script. A second level would change seven scripts for no gain; a package name carries the grouping just as well.
  - M6 follows the same rule: `@lugos/mcp` and `@lugos/a2a`.
- **`ag-ui` and `a2ui` do not depend on each other.** An A2UI surface reaches AG-UI through a structural `activities` option (section 4), so an application uses either one alone. `ag-ui` does not depend on `hitl` either: it types interrupt events locally as `Extract<AgentEvent, { type: 'interrupt' }>`.

### 2. Dependencies

| Package | Where | Version | Why |
|---|---|---|---|
| `@ag-ui/core` | runtime dependency of `@lugos/ag-ui` | 1.0.5, exact | The event types, the `EventType` values and `PROTOCOL_VERSION`; no dependency, `zod` stays an optional peer that lugos never loads at run time |
| `@ag-ui/encoder` | **not used** | — | One line of framing does not justify `protobuf` and a `protoc` downloader in every consumer's tree |
| `@ag-ui/client` | root dev dependency, test files only | 1.0.5, exact | The **oracle**: the official client's schemas, sequence verification and resume handling judge lugos's streams. Its tree (`@ag-ui/encoder`, `@ag-ui/proto`, `@bufbuild/protobuf`, `@protobuf-ts/protoc`, `rxjs`, `uuid`, `fast-json-patch`, `compare-versions`, `untruncate-json`) is MIT, Apache-2.0, BSD-3-Clause or 0BSD; `protoc` is never run |
| `zod` | root dev dependency (already) | 4.6.7 | Satisfies the client's peer and `@ag-ui/core/schemas` in tests |
| `@a2ui/agent` | root dev dependency, imported **only** by files named `*.oracle.test.ts` | 0.2.1, exact | The A2UI **oracle**. A rule added to `check-deps` enforces where it is imported. It never appears in the FR-C4 import list; Vitest isolates each test file, so its globals cannot reach the FR-C4 evidence |
| `elysia` | peer of `@lugos/elysia` (`>=1.4.32 <2`), root dev dependency 1.4.32 exact | 1.4.32 | The consumer's server. Its peers are pinned exactly as root dev dependencies: `@sinclair/typebox` 0.34.52, `exact-mirror` 0.2.9, `file-type` 22.3.0, `openapi-types` 12.1.3 (all MIT). `@types/bun` is not added in M3. 2.0 is a release candidate; supporting it needs a new decision |
| Nuxt | **nowhere in the tree** | — | 14 licence violations and `@vercel/nft` (section *Context*). A Nuxt smoke test belongs to the consumer's repository (*Pending maintainer decisions*, Q1) |

`@lugos/a2ui` has **no runtime dependency** beyond `@lugos/core`: it types its validator through the core's `Tool['validate']`, as `@lugos/tools` does.

### 3. AG-UI mapping: a pure fold over `AgentEvent`

`@lugos/ag-ui` maps a run's events to AG-UI events in its `domain` layer: a pure, synchronous fold with no clock, no ids and no I/O, so the same events always give the same AG-UI events. Each lugos event is mapped when it arrives; nothing is held back to look at the next one. Timestamps are omitted.

| lugos event | AG-UI events |
|---|---|
| `run.started` | `RUN_STARTED { threadId, runId, protocolVersion }` with the **client's** `threadId` and `runId`; `metadata.lugos.runId` holds the lugos `runId` |
| `step.started` | `STEP_FINISHED` for the previous step, if open, then `STEP_STARTED { stepName: 'step-<n>' }` |
| first `text.delta` of a `messageId` | `TEXT_MESSAGE_START { messageId, role: 'assistant' }`, then `TEXT_MESSAGE_CONTENT { messageId, delta }` |
| next `text.delta` of the same message | `TEXT_MESSAGE_CONTENT` |
| any other event while a message is open | `TEXT_MESSAGE_END` first, then that event's mapping |
| `decision` from `afterModel`, `guide` or `deny`, after a reply that streamed text | `CUSTOM { name: 'lugos.discarded', value: { messageId } }` (G3). The feedback itself is not sent: it goes to the model in a user message, not in an event |
| other `decision` | nothing: a decision's reason may describe the application's policy. What a `beforeTool` decision changes reaches the client through the tool result, as below |
| `tool.call` | `TOOL_CALL_START { toolCallId, toolCallName, parentMessageId? }`, `TOOL_CALL_ARGS { delta: <the whole input JSON text> }`, `TOOL_CALL_END` |
| `tool.result` | `TOOL_CALL_RESULT { messageId: '<callId>-result', toolCallId, content: <JSON text of the output>, role: 'tool' }`, then the caller's activity, if any (section 4) |
| `usage` | `CUSTOM { name: 'lugos.usage', value: { usage } }` (G4; `cost?` removed by the [ADR 0002, amendment of 2026-11-30](0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)) |
| `interrupt` | nothing at once; collected for `RUN_FINISHED` |
| `object.delta` | nothing (the core does not emit it) |
| `run.finished` `end` | `RUN_FINISHED { outcome: { type: 'success' }, result? }`, with `result` set to the run's output whenever there is one |
| `run.finished` `interrupted` | `RUN_FINISHED { outcome: { type: 'interrupt', interrupts } }`, one `Interrupt` per request: `id` = `requestId`; `reason` = `tool_approval` when the request concerns a tool call, else `approval`; `message` = the request's reason; `toolCallId` = its `callId`; `expiresAt` from the `interrupts` hook (section 4); `metadata.lugos.effect` when the request has one (section 9) |
| `run.finished` `max_steps`, `budget`, `aborted`, `denied` | `RUN_FINISHED { outcome: { type: 'cancelled' } }`: AG-UI requires a run stopped by a limit or on purpose to end cancelled |
| `run.error` | `RUN_ERROR { message, code? }`, and nothing after it |

- **Tool results reach the client exactly as they reach the model.** That includes error results with their message, a `beforeTool` deny (`{ code: 'denied', message: <reason> }`) and a `beforeTool` guide (a value holding the feedback). An application that must keep such text from the browser writes its reasons and tools accordingly; the README says so (D-2).
- **`RUN_ERROR` messages are fixed.** The message is a constant text per code (`The run failed (<code>).`, or `The run failed.` without a code), never `run.error`'s own message, which may carry an adapter's internals. `code` is the error's code. The full error stays in the server's `RunResult`.
- **Every `RUN_FINISHED`** carries `metadata.lugos.stopReason` (`end` on success), so a client can tell `budget` from `aborted`.
- **Usage.** `RUN_FINISHED` and `RUN_ERROR` carry `usage: [{ inputTokens, outputTokens }]`, the run's summed usage, **only when no term is estimated**. AG-UI forbids reporting an unknown count as 0, and an estimated `Usage` does not say which count was unknown. ~~Cost travels only in `CUSTOM lugos.usage`.~~ Since the [ADR 0002, amendment of 2026-11-30](0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism), no event carries a cost.
- **Closing.** Before `RUN_FINISHED`, the fold closes the open text message and the open step. Tool calls are never left open: `START`, `ARGS` and `END` come together.
- **Never sent:** the run state of an `interrupt` event (it holds the whole transcript, including the agent's instructions), decision reasons and feedback, the agent's instructions, and `run.error` messages.
- **Two run ids (G6).** The AG-UI `runId` is chosen by the client and changes on resume; the lugos `runId` stays the same (glossary: *run*). `metadata.lugos.runId` is informative only: the server never looks a run up by an id the client sends, only by the requests the server recorded (section 5).
- **Structured output (G2) is not hidden in M3.** An agent with an `output` schema streams its JSON as text. The M3 pattern carries interfaces in tool results instead (section 7), so no criterion needs a switch.

### 4. SSE framing and a framework-agnostic handler

- **Framing is written in lugos:** each event is one frame, `data: ` + `JSON.stringify(event)` + `\n\n`. `JSON.stringify` escapes line breaks, so a delta containing `\n\n` cannot split a frame. No keep-alive comment is sent: it needs a timer, ~~and the probe showed that Elysia keeps a silent stream open~~ and the server's idle timeout is the caller's setting ([amendment of 2026-12-11](#amendment-2026-12-11-runtime-idle-timeouts)). The README notes that a proxy must not buffer the response, and that the request body size limit is the server's configuration (D-2).
- **`aguiHandler(options)`** in `@lugos/ag-ui` returns `(request: Request) => Promise<Response>`, usable by any Web-standard server:

  ```ts
  type InterruptEvent = Extract<AgentEvent, { type: 'interrupt' }>
  aguiHandler({
    agent,
    start: (ctx: { request: Request; body: RunAgentInput; resuming: boolean }) =>
      Response | { input?: string; context?: Context; model?: ModelPort } /* or a promise of either */,
    resume?: (ctx: { request: Request; body: RunAgentInput }) =>
      Promise<
        | Response
        | { resume: SerializedRunState; approvals: Approvals; context?: Context; model?: ModelPort }
        | { pending: readonly { request: ApprovalRequest; expiresAt?: string }[] }
      >,
    interrupts?: (events: readonly InterruptEvent[]) =>
      Promise<{ readonly [requestId: string]: { expiresAt?: string } }>,
    activities?: (event: AgentEvent) => AguiActivity | undefined,
  })
  ```

  - **Before the run, refusals are HTTP statuses with no stream** (AG-UI): a body that is not a `RunAgentInput` gives 400; a request with `resume` entries and no `resume` hook gives 400; a `start` or `resume` hook that returns a `Response` (for example 401 or 429) has that response sent as is, and no model call happens; a new run whose `start` returns no `input` gives 400; a hook that throws gives 500 with a generic body.
  - **On a resume, the `resume` hook owns the whole sequence** (section 5 gives the plugin's order) and calls `start` itself, with `resuming: true`, before writing anything. The resumed run uses the `context` and `model` it returns: a resumed run never inherits a credential (ADR 0005). A `pending` result streams `RUN_STARTED`, then `RUN_FINISHED` with an interrupt outcome built from those requests (as in section 3) and `metadata.lugos.stopReason: 'interrupted'`; nothing runs.
  - **The body check is lugos's own**, structural and dependency-free: `threadId` and `runId` non-empty strings, `messages` an array of objects with a string `role`, `resume` entries with a string `interruptId` and a `status` of `resolved` or `cancelled`. Unknown keys are kept, for forward compatibility. The body's `tools`, `context`, `state` and `forwardedProps` never reach the model; only `start` sees them.
  - **After the run starts, failures are events** (`RUN_ERROR`).
  - **Abort of a new run.** The handler creates the run's `AbortController` and links it to `request.signal` and to the cancellation of the response body, whichever fires first. The probes showed that a client abort fires `request.signal` both in process (where the body stream is not cancelled) and over a real socket with Elysia.
  - **A resumed run is detached from the client.** Neither signal aborts it: an approved `write` tool must not be left half done with its run already claimed, which no later resume could repair. The handler keeps consuming the run's events after the client is gone and drops the frames. The application's `AbortSignal` handling, if it needs one, stays in the agent's own tools.
  - **Interrupts are announced only once recorded.** When a run ends `interrupted`, the handler awaits `interrupts(events)` before emitting anything that depends on the interrupts: the activities derived from `interrupt` events, then `RUN_FINISHED`. A client can never answer a request the server has not stored. A client abort never cancels this hook. Without the hook, or when it rejects, the run ends with `RUN_ERROR { code: 'interrupt_not_recorded' }` and no interrupt activity is emitted: an interrupt nobody can resume must not look resumable.
  - **Activities.** `activities(event)` returns `{ messageId, activityType, content, replace? }` or nothing; the handler emits it as `ACTIVITY_SNAPSHOT` right after the events mapped from `event`, except for `interrupt` events (above). The option is typed structurally, so `@lugos/a2ui` can supply it without either package importing the other.
  - The response has `content-type: text/event-stream` and `cache-control: no-cache`.

### 5. The Elysia plugin

```ts
app.use(lugos({
  agents: { reader, summarizer },
  start: (ctx) => ({ input: lastUserText(ctx.body), context: { visitor: ctx.request.headers.get('x-visitor') } }),
  approvals: {
    desk,                                   // createApprovals({ store, clock }) from @lugos/hitl
    actor: (request) => session(request)?.user ?? new Response(null, { status: 401 }),
    canAnswer: (actor, record) => actor === 'editor',
    assign: (interrupts) => ({ assignees: ['editor'], ttlMs: 7 * 86_400_000 }),
  },
  activities,                               // optional, for example a2uiActivity(catalog)
  prefix: '/ai',                            // optional
}))
```

`lastUserText` and `session` are the application's functions.

- **Routes:**

  | Route | Does |
  |---|---|
  | `POST <prefix>/agents/:name/runs` | The AG-UI endpoint, through `aguiHandler`: a new run, or a resume when the body has `resume` entries. 404 for an unknown agent |
  | `GET <prefix>/approvals` | The actor's queue (`desk.queue({ assignee: actor })`), 200 with the records; the `actor` hook's `Response` (for example 401) otherwise |

- **One write path for answers.** Answers are written only by a resume. There is no separate answer route: two paths would need two sets of checks and could disagree. An editor who answers days later sends a `POST` to the runs route with resume entries for the stored requests, either as a raw `RunAgentInput` (any `threadId` and a new `runId`, `messages: []`, `resume`) or through a client restored with the pending interrupts from the queue.
- **`approvals` fails closed.** `actor`, `canAnswer` and `assign` are required: a missing one throws `LugosConfigError` when the plugin is built. Without `approvals`, the queue route is not mounted, resume requests get 400 and interrupts end with `RUN_ERROR` (section 4).
- **Who may answer, who is assigned and for how long** are the application's policy, through these hooks. **Only `canAnswer(...) === true`, awaited, is consent**; any other value refuses, and a throw gives 500.
- **Resume, in this order.** Steps 1 to 5 write nothing, so a refusal at any of them leaves the store unchanged:
  1. the body check (400);
  2. the actor, from `approvals.actor(request)`, resolved **before any lookup**: its `Response` is sent as is (401), so an unauthenticated caller learns nothing about request ids;
  3. lookups: each entry's `interruptId` is read with `desk.get`; a record whose run belongs to another agent (`desk.runAgent`) gives 404 before any other check, so the route reveals nothing about that run (amended during M3, decisions 04:30 and 05:15); an unknown id gives 404, entries of two runs give 400, an invalid `resolved` payload gives 400, and an answer that differs from one already recorded on a record read here gives 409. The lugos run is the records' `runId`, never an id from the client;
  4. `canAnswer(actor, record, answer)` for **every** entry (the planned answer was added during M3's review, decisions 11:00): any refusal gives 403, a throw 500;
  5. `start(ctx)` with `resuming: true`: its `Response` (for example 429) is sent as is;
  6. the answers are written: `resolved` with payload `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`, and `cancelled` as denied with the reason `cancelled`. A repeated identical answer is accepted. A different answer was already refused at step 3; only a concurrent writer between steps 3 and 6 can still cause a conflict here, which gives 409 and may leave the answers written before it in place. An expired request resumes as denied (ADR 0004, section 4);
  7. `desk.resumeOptions(runId, { agent })`, which claims the run (the agent check repeats there as a second guard): `ready` starts it with `resume`, `approvals` and the `context` and `model` from step 5; `claimed` gives 409; `missing` gives 404; `pending` is returned to `aguiHandler` as `{ pending: [{ request, expiresAt }] }`, each request rebuilt from a pending record (`requestId`, `requestReason`, `callId`, `toolName`, `input`, `effect`) with the record's `expiresAt` in ISO 8601, so the stream lists the requests still pending, as AG-UI allows, and runs nothing.
- **The still-pending branch serves other clients.** The official client never sends a partial resume, an unknown interrupt id while interrupts are pending, or an answer to an interrupt whose `expiresAt` has passed by its own clock. The server handles these cases anyway, because other clients, and an editor answering through a raw request, can send them.
- **A forged `runId` reaches nothing.** A new-run body whose `runId` repeats an earlier AG-UI or lugos run id starts a new lugos run, with a new `runId`; only resume entries, checked as above, reach stored runs.
- **Recording.** The plugin's `interrupts` hook calls `desk.record(events, assign(events))` and returns each request's `expiresAt` in ISO 8601.
- **No other state.** The plugin keeps no thread, no session and no run registry: the approval store is the only persistence, and it is the caller's adapter.

### 6. A2UI v1.0: a dependency-free validator over a closed catalogue

The M3 scope is what the fixed-schema pattern (section 7) needs: one complete surface per payload. Everything else is refused, never passed unchecked.

- **`readCatalog(document)`** reads the caller's catalogue (a JSON value the application imports; nothing is ever fetched) and returns a `Catalog`. It throws `LugosConfigError`, naming the place, when:
  - `catalogId` is missing or not a string;
  - a component has no `component` constant, or is named `Surface` (reserved);
  - a `$ref` points outside the document, other than to a supported common type;
  - a schema uses a keyword outside the supported subset (`type`, `const`, `enum`, `properties`, `required`, `additionalProperties`, `items`, `oneOf`, `$ref`, `description`, `title`);
  - `functions` is not empty;
  - `allowedParents` or `allowedChildren` names an unknown component.

  The official basic catalogue is refused, because it uses functions and common types outside this scope; applications write their own closed catalogue.
- **Supported common types** (names and shapes as in A2UI v1.0 `common_types.json`); the others are refused by `readCatalog`:
  - `ComponentId`, a string;
  - `ChildList` in its array form; the template form is refused;
  - `DataBinding`, exactly `{ "@path": <string> }` with no other key; `{ path }` is refused;
  - `DynamicString`, a string or a `DataBinding`; a function call is refused;
  - `Action` in its event form only: `{ event: { name, userMessage?, context? } }`, where `userMessage` is a `DynamicString` and each `context` value is a string, number, boolean or `DataBinding`; objects, arrays and function calls are refused.
- **Implicit common properties** of every component (`ComponentCommon`):
  - `id`, required, and `component`;
  - `@accessibility`, per `AccessibilityAttributes`: `label` and `description` as `DynamicString`, `live` one of `off`, `polite` and `assertive`, `hidden` a boolean or a `DataBinding`; no other key;
  - `@metadata`, holding only `extensions`, whose keys are identifiers (the same UAX #31 pattern as ids) and whose values are any JSON;
  - a per-component `@catalogId` is refused, so no component can be resolved against another catalogue.
- **`checkMessages(catalog, payload)`** returns a list of errors, empty when valid, and **never throws**, whatever the value. Each error is `{ code, surfaceId?, path, message }` with the A2UI codes `VALIDATION_FAILED`, `UNALLOWED_PARENT` and `UNALLOWED_CHILD`. It checks:
  - **the envelope:** the payload is exactly one message with `version: "1.0"`, holding `createSurface` and no other key; `createSurface` has a `surfaceId`, a `catalogId` **equal to the catalogue's** (a payload cannot select another catalogue), inline `components` and an optional `dataModel`, and no `theme`. `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction` and `agentFunctionResponse` are refused in M3;
  - **closed components:** each component names a catalogue component; its properties are the catalogue's or the implicit ones, with no other name, every required one present and each value valid against the subset; a function call is refused, since the catalogue declares no function;
  - **integrity:** exactly one component with id `root`; unique ids; ids matching `^[\p{XID_Start}_][\p{XID_Continue}]*$` (flag `u`); every child reference resolves; every component is reachable from `root`; no cycle; `allowedParents` and `allowedChildren` hold.
- **`a2uiPayload(catalog)`** is a Standard Schema validator of `{ a2ui_operations: [...] }`, usable as a `defineTool` `output`. An invalid value gives the tool result `output_invalid` with one issue per error, so the model can repair it, within `maxSteps` (ADR 0004, section 2). A run that never produces a valid payload ends `max_steps`: invalid interfaces fail closed.
- **`a2uiActivity(catalog)`** returns the `activities` function of section 4: for a `tool.result` of kind `value` whose output is `{ a2ui_operations }` **and passes `checkMessages`**, it returns `{ messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true }`, the carrier convention of `@ag-ui/a2ui-middleware` (not normative). Anything else returns nothing.
- **The runtime check stays** even though the pattern of section 7 makes most errors impossible: it is what keeps an invalid interface from ever reaching a renderer, whatever produced it.
- **User actions** (`forwardedProps.a2uiAction.userAction` in that convention) are not interpreted by lugos. The application maps them, for example to resume entries.
- **Why not `@a2ui/agent`:** global definitions on import, exceptions instead of values, 41 MB and 0.x churn. It stays the oracle of the tests (section 2).

### 7. Production pattern: fixed schema, pure render

- The **recommended** way to produce interfaces: the application defines its own **blocks** (for the reader conversation: `AnswerCard`, `Paragraph`, `Citation { passageId }`, `Abstention`) as a `defineTool` input schema. The model fills blocks; the tool's `execute` calls the application's **pure `render(blocks)`**, which compiles them into one `createSurface` with inline components; `a2uiPayload(catalog)` validates the result.
  - The model never writes component trees, ids or bindings, so most integrity errors cannot happen.
  - Citations are data (`passageId`), so a scorer and the grounding guard read them without parsing text.
- **Dynamic generation** (the model emits A2UI directly) is not an M3 pattern.

### 8. A grounding guard in `@lugos/rag`

- **`groundedCitations({ cited, tool?, feedback? })`** returns a `Middleware` whose `afterModel` hook reads the reply's cited passage ids through the caller's `cited(reply)` accessor, and the passage ids retrieved **in this run** from the `tool` parts of `ctx.messages` for the retrieval tool `tool` (default `search`), unwrapping edited results.
  - A cited id that was not retrieved gives `guide`, with feedback naming the ids: the reply is discarded, including its tool calls (the core emits `tool.call` only after `afterModel`), and the model tries again within `maxSteps`.
  - A citation in the same reply as its search is not grounded yet, so it is guided too.
  - A truncated retrieval result counts as retrieving nothing: a hidden passage can never ground a citation.
- **Reason:** chunk ids are guessable, and the mandatory filter guards retrieval, not the model's output. Without the guard, a model could cite a draft id it never saw, and a citation surface would link it. The guard closes "0 citations of a draft" for every application, not only the example.
- **Abstention stays the application's rule.** The guard checks grounding only; which block means "abstain" is the application's.

### 9. Approval requests carry their effect and reason (`lugos-9rz`): included

- **Core:** `ApprovalRequest` gains `effect?: Effect`.
  - **Mechanism.** The shell knows the agent's tools; the pure `transition()` does not. The shell passes the tool's effect in the inputs it feeds back: the approval outcome of a tool call (`needsApproval`) and the outcome of a `beforeTool` decision. `transition()` copies it into the request, so it stays pure. `ToolSpec` and `ModelRequest` do not change.
  - **Which requests have one:** every request about a tool call, `needsApproval` or a `beforeTool` interrupt (a `beforeTool` hook only sees calls to known tools). A `beforeModel` interrupt has no call and no effect.
- **Records:** `ApprovalRecord` gains `requestReason?: string`, the request's own reason; its existing `reason` stays the answer's. `@lugos/hitl` fills `effect` and `requestReason` when recording.
- **Contract:** `approvalStoreContract` gains a case checking that a store keeps both fields. This is **breaking for third-party stores** that drop unknown fields; the changeset says so.
- **API snapshots changed:** `api/core.d.ts` and `api/hitl.d.ts`. The testing package changes behaviour only (a new `approvalStoreContract` case), so `api/testing.d.ts` stays the same (corrected during T2b).
- **AG-UI:** `Interrupt.metadata.lugos.effect` carries the effect.
- **Why now:** the editor decides from what the tool does and why it stopped; both reach the approval surface only through these fields. Adding them before the consumer integrates avoids a breaking change later. The cost is about ten core lines (core: 1,539 of 2,000).
- **`lugos-hxd` (`isToolError`) is not included:** no M3 criterion needs it; the guard reads `ToolResult.kind`.

### 10. One turn per AG-UI run; client input is untrusted

- **One AG-UI run is one lugos run with one input (G1).** AG-UI sends the whole conversation; the `start` hook receives it and returns the input. The default is to answer the last user message; an application may fold earlier messages into the input, where they stay **user content**.
- **System and developer messages from the client never reach the system role.** The core places the input in a user part (invariant 3), and only the agent's own `instructions` are system content. A client cannot gain authority by sending a `system` message.
- **Client tools, context and state never reach the model.** The model sees only the agent's tools. Frontend tools, shared state (`STATE_*`) and `MESSAGES_SNAPSHOT` are not used in M3.
- Multi-turn conversations need a core change to `Agent.run` (Q3).

### 11. Tests, oracles and examples

- **Seams.** Mapping criteria test `@lugos/ag-ui`'s entry points. Every criterion whose response is a stream also passes it to the official client through one shared test helper, which fails on any verification error. Plugin criteria name their seam: `HttpAgent` with `fetch: (url, init) => app.handle(new Request(url, init))`, or a **raw request** (`app.handle(new Request(url, { method: 'POST', body }))` with a hand-built `RunAgentInput`) for what the official client refuses to send: partial resumes, unknown interrupt ids and late answers.
- **Clocks.** Wherever the official client drives an interrupt, the server's fixed clock starts at 2200-01-01T00:00:00Z, because the client compares `expiresAt` with the real time. Expiry is tested with raw requests only.
- **A2UI.** Criteria compare `checkMessages` with the oracle on the same payloads and the same catalogue, written for lugos.
- **Examples.** `examples/reader-conversation` reuses the golden-set corpus with the grounding guard, the example catalogue and adversarial scripted models; `examples/summary-to-validate` shows the approval flow with an A2UI approval surface (a `TextField` bound to `/summary`, Approve and Deny buttons whose action context holds the `requestId`). Both run offline.
- **Network criterion.** It runs one question with the real provider adapter, chat only (embeddings from `hashEmbedder`), over **synthetic cassettes written by hand in the provider's wire format**, as M1 did before its live session (a decision to log in [decisions.md](../context/decisions.md)). They live under `examples/reader-conversation/cassettes/`; the cassette scan is extended to `examples/**/cassettes`. Recording real ones is Q2.

### 12. Graph, checks and size

- **`dependency-graph.json`** (a design change that this ADR authorizes):
  - `@lugos/ag-ui`: `lugos` `[@lugos/core]`, `external` `[@ag-ui/core]`, `test` `[@lugos/testing]`, layers `domain` → `runtime`, `domain` pure;
  - `@lugos/a2ui`: `lugos` `[@lugos/core]`, `external` `[]`, `test` `[@lugos/testing, @lugos/tools]`, layers `domain` → `runtime`, `domain` pure;
  - `@lugos/elysia`: `lugos` `[@lugos/core, @lugos/hitl, @lugos/ag-ui]`, `external` `[elysia]`, `test` `[@lugos/testing]`, layers `domain` → `runtime`, `domain` pure;
  - the `$comment` drops its M3 note.
- **Check changes** (design changes this ADR authorizes, made in the scaffolding task):
  - `check-deps` refuses an import of `@a2ui/agent` outside a `*.oracle.test.ts` file;
  - the cassette scan covers `examples/**/cassettes` as well as `packages/*/test/cassettes`.
- **Size targets in non-test lines:** ag-ui ≤ 600, a2ui ≤ 400, elysia ≤ 400 (the HTTP semantics live in `aguiHandler`); rag stays ≤ 900 with the guard; the core grows by at most 20 lines.

## Pending maintainer decisions

Each has a recommended default that this ADR already supports.

- **Q1. The roadmap criterion "A test Nuxt page receives AG-UI events" cannot be met inside the lugos tree**, because Nuxt brings 14 licence violations and `@vercel/nft`, which M3 forbids.
  - Recommended rewording: "The official AG-UI client receives the events in lugos's tests, and a Nuxt smoke test passes in the first consumer's repository."
  - Default meanwhile: FR-EL1 proves the first half; the milestone report flags the second.
- **Q2. "Correct abstention ≥ 90 % on out-of-corpus questions" is tautological offline:** with scripted models, abstention is scripted. An honest measure needs one live recording of the golden set against the provider (estimated within the free tier), then replay in CI.
  - Recommended: approve the recording.
  - Default meanwhile: FR-E2 measures abstention with adversarial scripted models and says it is not a model-quality measure; the live measure is deliverable D-3, done only after approval.
- **Q3. Does the reader conversation need follow-up questions in M3?**
  - Recommended default: no. One turn per run (section 10); the `start` hook may fold history into the input as untrusted user content.
  - If yes: an ADR amendment lets `Agent.run` take prior messages, at a core cost to be measured.

## Consequences

- **Public API changes** (snapshots, READMEs and changesets in the same change):
  - three new packages;
  - `ApprovalRequest.effect`, `ApprovalRecord.requestReason` and the new `approvalStoreContract` case (breaking for third-party stores);
  - `groundedCitations` in `@lugos/rag`.
- **The README's `@lugos/protocols` section** becomes `@lugos/ag-ui` and `@lugos/a2ui`, and its dependency graph changes accordingly; ADR 0001, section 2, is superseded on the nested layout. The README's `@lugos/elysia` sketch (`POST /runs`, `POST /runs/:id/resume`, `GET` and `POST /approvals`, an `auth` hook) is replaced by section 5.
- **Trust boundaries:** run state, decision reasons, instructions and error messages never leave the server; tool results do, as the model sees them; client messages are user content; interrupts are announced only after they are stored; resumes check the actor before any lookup and write nothing until every check passed; invalid interfaces never reach a renderer.
- **Deferred:**
  - hiding structured-output text (G2);
  - multi-turn runs (Q3);
  - frontend tools, shared state and message snapshots;
  - A2UI updates, deletions, functions, templates and the remaining common types; dynamic generation;
  - an `Interrupt.responseSchema` for answers;
  - keep-alive comments;
  - Elysia 2.0.
- **Risks:**
  - `@a2ui/agent` 0.x may change between pins; the oracle is pinned exactly and confined to `*.oracle.test.ts` files. Whether it accepts a catalogue written for lugos is checked first in the A2UI task; if not, that task stops and reports.
  - AG-UI's A2UI carrier convention is not normative; it is isolated in `a2uiActivity`.
  - A resumed run that the client abandoned still runs to its end and spends its budget; its budget limits still apply.

## Amendment 2026-12-11: runtime idle timeouts

Recorded with the follow-up `lugos-9tm.9` of the review of 11 December 2026 (finding services-ts-01). The probe of §3 saw Elysia keep a silent stream open for 12 s, and §4 concluded that no keep-alive was needed. That holds only below the runtime's idle timeout: `Bun.serve` closes a connection idle for 10 s by default, and Elysia's Bun adapter passes `idleTimeout: 30` (Elysia 1.4.32, `dist/adapter/bun/index.mjs`), so a stream silent for 30 s is closed. The handler ties the run to `request.signal`, so the close aborts the run. The review measured both: a run cut at 10 s under `Bun.serve` and at about 32 s under Elysia's `listen`, each with `aborted=true`.

The decision of §4 stands: no keep-alive timer in lugos, since a timer would start one in every handler and the idle timeout is the server's configuration, as the body size limit is (D-2). The `@lugos/ag-ui` and `@lugos/elysia` READMEs name both defaults under *Deployment notes* and show the setting (`Bun.serve({ fetch, idleTimeout })`, `app.listen({ port, idleTimeout })`), and the reader-conversation example sets it. A heartbeat whose ticker the caller supplies stays deferred, with the keep-alive comments of *Consequences*.

## Amendment 2026-12-12: JSON-only runs and a neutral router

Approved by the maintainer (decisions, 12 Dec, "Maintainer: lugos-38i, the three service proposals and their reference window"); findings services-py-03 and services-ts-04 of the [review of 11 December 2026](../context/review-2026-12-11.md).

**A run is posted as `application/json` (§4).** Before it reads the body or calls a hook, `aguiHandler` checks the request's `content-type`: its media type, compared without case and without its parameters, must be `application/json`. Anything else, a missing header included, gets 415 in `text/plain`. A page on another site can make a browser send `text/plain`, `multipart/form-data`, `application/x-www-form-urlencoded` or an untyped body without a CORS preflight, with the user's cookies; `application/json` always needs the preflight, which fails unless the application allows that origin. The check does not replace authentication, and an application whose CORS policy reflects any origin with credentials gets nothing from it. A client that posted a run under another type, which 0.9.0 accepted, must now name the type; the official client's `HttpAgent` already does. The plugin inherits the check; an unknown agent name is still 404 first.

**The router without Elysia (§5).** `@lugos/elysia/router` is a second entry point that exports `aguiRouter(options)`, with the plugin's `LugosOptions`, and returns `(request: Request) => Promise<Response>`:

- `POST {prefix}/agents/{name}/runs` and, with `approvals`, `GET {prefix}/approvals` answer as the plugin's routes: one implementation serves both, and only the matching of paths differs. The router matches paths exactly, takes `prefix` as literal text (a missing leading slash is added and it is percent-encoded, as Elysia does) and percent-decodes `name` once, leaving an encoded slash as `%2F`, as Elysia and Python's `agui_router` do. Elysia also accepts a trailing slash, answers `HEAD` on the queue and reads `:name` in a prefix as a parameter.
- An unknown name, or one that does not decode, gets 404 `Unknown agent.`; any other path or method gets 404 `Not found.` in `text/plain`, as Python's `agui_router` does.
- Construction throws the plugin's `LugosConfigError`s.
- The entry point never loads Elysia, whose peer is therefore optional in the manifest. An application that uses the plugin installs Elysia, as before. By the rule of ADR 0013 §5 and §6 for optional peers, the package's SBOM and its per-package licence check no longer list Elysia and its dependencies, and the `pack` smoke no longer imports Elysia as a need of the archive; it still imports both entry points, and Elysia stays a pinned development dependency.

Rejected: the router in `@lugos/ag-ui`, which would need `@lugos/hitl` (§1 and ADR 0024 §3 keep the reference's `@lugos/ag-ui` on `core` only); a package of its own, heavier than the feature.
