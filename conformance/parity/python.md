# Parity map: Python implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2), wave 4 (`a2ui`, `ag-ui`, `elysia`, `mcp`, `a2a`; `elysia`'s entries ported by `python/ag-ui/tests`) is M19's ([ADR 0024](../../docs/decisions/0024-python-protocol-ports.md), section 5). `check-parity` counts the entries the Python implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

| Reference file | Ported | Gaps |
|---|---|---|
| `packages/a2a/test/acceptance/connect.test.ts` | 1 / 1 | — |
| `packages/a2a/test/acceptance/durable.test.ts` | 2 / 2 | — |
| `packages/a2a/test/acceptance/execute.test.ts` | 3 / 3 | — |
| `packages/a2a/test/acceptance/import.test.ts` | 1 / 1 | — |
| `packages/a2a/test/acceptance/rounds.test.ts` | 3 / 3 | — |
| `packages/a2a/test/conformance/client-parse.test.ts` | 1 / 1 | — |
| `packages/a2a/test/conformance/fixture.test.ts` | 1 / 1 | — |
| `packages/a2a/test/conformance/versions.test.ts` | 1 / 1 | — |
| `packages/a2a/test/unit/imports.test.ts` | 0 / 2 | "carries NFR-4 of M7: imports only @a2a-js/sdk/client, @a2a-js/sdk and @a2a-js/sdk/errors outside lugos, and no node:* module": divergence D-49<br>"carries NFR-4 of M7: reads every import form, so a node:* import or a server entry would be caught": divergence D-49 |
| `packages/a2a/test/usage/answer-a-remote-agent-question.test.ts` | 2 / 2 | — |
| `packages/a2a/test/usage/approve-before-a-message-is-sent.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/connect-to-a-remote-agent.test.ts` | 4 / 4 | — |
| `packages/a2a/test/usage/delegate-a-task-to-a-remote-agent.test.ts` | 2 / 2 | — |
| `packages/a2a/test/usage/handle-a-failed-remote-task.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/keep-messages-on-the-agents-origin.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/send-credentials-with-each-request.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/stop-a-delegated-task.test.ts` | 1 / 1 | — |
| `packages/a2ui/test/acceptance/messages.oracle.test.ts` | 2 / 2 | — |
| `packages/a2ui/test/usage/check-a-surface-before-rendering.test.ts` | 4 / 4 | — |
| `packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts` | 1 / 1 | — |
| `packages/a2ui/test/usage/let-the-model-repair-an-invalid-interface.test.ts` | 2 / 2 | — |
| `packages/a2ui/test/usage/read-a-closed-catalogue.test.ts` | 3 / 3 | — |
| `packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts` | 2 / 2 | — |
| `packages/ag-ui/test/acceptance/answer-channel.test.ts` | 0 / 2 | "FR-TC7: given an agent with endOn: 'answer', served: a run whose replies call search, then call answer with text holding a sentinel alongside the call; a run whose model replies with text only, holding a sentinel, when the client runs each, then no frame of either stream is a TEXT_MESSAGE_* event and neither sentinel appears in any frame; the first stream ends with RUN_FINISHED outcome success and result equal to the answer tool's value; the second ends with RUN_ERROR code tool_call_missing; the client completes both": pending T4<br>"FR-HT3: given the 'held' run of FR-HT1, with a sentinel in the guided reply's text, served, when the client runs it, then the guided reply opens no TEXT_MESSAGE_START and no CUSTOM lugos.discarded is sent; the sentinel appears in no frame; the second reply's text comes as one TEXT_MESSAGE_START, one TEXT_MESSAGE_CONTENT and one TEXT_MESSAGE_END, before its TOOL_CALL_START; the client completes the stream": pending T4 |
| `packages/ag-ui/test/acceptance/claim-release.test.ts` | 0 / 2 | "FR-FU6: given aguiHandler serving resumes with release whose run emits run.started, then only usage events or none, then run.error (codes audit_failed, run_store_failed, lease_lost), for a resume whose approvals approve no tool call, durable or not (a denial, or an approval of a request about no tool call), when each resume is served, then release is called exactly once, after the run emitted its terminal event; the client receives RUN_STARTED and RUN_ERROR with the code; and a release that rejects leaves the response unchanged": pending T4<br>"FR-FU7: given resumes served with release: a resume that approved a tool call, durable or not, refused by an audit sink before its first pull; the same resume whose approved tool ran and whose afterTool decision entry the sink refused; a resume whose run emits step.started or tool.result before run.error; one that finishes; one whose agent.run throws, when they are served, then release is not called in the first four, and the fifth awaits release, then answers 500": pending T4 |
| `packages/ag-ui/test/acceptance/durable.test.ts` | 0 / 1 | "FR-DU4: given aguiHandler with a start returning a save port double as durable; a resume hook returning another double, then { unrecorded: events, runId }; a run that interrupts with an unknown-outcome request; a start that also returns a durable when resuming, when the client runs a new run, resumes the interrupted one, then sends a resume answered unrecorded, then the first double's created save comes before the RUN_STARTED frame is written; the unknown-outcome run ends with RUN_FINISHED outcome interrupt and one interrupt { id: requestId, reason: 'outcome_unknown', message, toolCallId } with metadata.lugos.effect: 'write' and metadata.lugos.idempotencyKey equal to the key; the resumed run saves through the resume's double, never start's; on unrecorded, the interrupts hook receives those events and the request context, the stream ends with the interrupt outcome listing them, and no model call is made; each event passes the schema; the client completes the streams": pending T4 |
| `packages/ag-ui/test/acceptance/elicitation.test.ts` | 0 / 1 | "FR-ASK5: given an agent whose ask call interrupts, served with an interrupts hook that records its arguments and gives an expiresAt, when the client runs it, then the hook receives the interrupt events and the request context (request, body) of that AG-UI run; RUN_FINISHED has outcome interrupt with one interrupt { id, reason: 'elicitation', message, toolCallId, responseSchema, expiresAt }: id is the requestId; message equals the input's message; responseSchema is the oneOf of ADR 0007, section 4, whose accept branch's content equals the input's requestedSchema; metadata.lugos.requestedSchema equals it too; each event passes the schema; the client completes the stream": pending T4 |
| `packages/ag-ui/test/acceptance/handler.test.ts` | 0 / 3 | "FR-AG4: given a run interrupted by an approval on a write tool and a beforeTool interrupt on a read tool with a sentinel in its instructions, a run interrupted by beforeModel, a delayed interrupts hook and an activity per interrupt, when they are served, then each run finishes with one interrupt per request with its id, reason, message, expiry, tool call and effect, no frame is written while the hook runs, the activities follow it before RUN_FINISHED, the sentinel is in no frame and the client completes both streams": pending T4<br>"FR-AG6: given an activities function that returns an activity for one tool result and nothing for other events, when the run is served, then exactly one ACTIVITY_SNAPSHOT with its fields follows that tool result and the client completes": pending T4<br>"FR-AG10: given stub resume hooks returning a stored run with a per-run model and context or pending requests, and an interrupts hook waiting on a latch, when new runs are aborted by their request or by cancelling their body, a resumed run is aborted both ways, and an interrupting run is aborted while the hook waits, then the resumed run uses the per-run model and context and reaches its end unaborted, the pending result streams its interrupts without a model call, the new runs' model calls are aborted with no later call, and the hook runs to completion": pending T4 |
| `packages/ag-ui/test/acceptance/mapping.test.ts` | 0 / 3 | "FR-AG1: given a scripted run with client ids t1 and r1, whose first reply streams awkward text and calls a tool and whose second ends, and a variant without usage, when aguiEvents maps it twice and it is served and read by the client, then the mappings are identical and ordered, carry both run ids, each model call's usage, a success with the output and RunResult's usage, pass the schema, are framed one per data line, and the client completes": pending T4<br>"FR-AG2: given runs ending with max_steps, budget, aborted during a text stream and denied, a run whose second model call fails unsent with a sentinel and provider_error, and a variant that fails sent without usage, when they are mapped and served, then the first four end cancelled with their stop reason after closing every message and step, the failure ends with a fixed RUN_ERROR carrying RunResult usage and nothing after it and no sentinel, the variant has no usage, and the client completes each stream": pending T4<br>"FR-AG3: given a run with a beforeTool deny, a beforeTool guide and a throwing tool, then a streamed reply calling a tool that afterModel guides with a sentinel, then a second reply, when it is mapped and served, then each TOOL_CALL_RESULT content is the JSON text of what the model receives, the guided message ends normally and is followed by lugos.discarded right at the decision, its tool call produces no event, the sentinel is in no frame, and the client completes": pending T4 |
| `packages/ag-ui/test/unit/entry-point.test.ts` | 0 / 1 | "exports aguiEvents and aguiHandler": pending T4 |
| `packages/ag-ui/test/usage/ask-the-user-to-fill-a-form.test.ts` | 0 / 1 | "given an agent whose tool asks for a contact form, when the run is served, then RUN_FINISHED carries one elicitation interrupt with the message, the form and a responseSchema for the answer, and never the carried state; and the answer the page sends back reaches the tool with its carried state": pending T4 |
| `packages/ag-ui/test/usage/decide-in-start-who-runs-what.test.ts` | 0 / 4 | "given a start hook that reads the user from the request and the locale from the body, when a user posts a question, then the tools receive start's context, the run uses start's model, and the client's tools and state never reach the model": pending T4<br>"FR-AG8: given a start hook that refuses with its own 429 Response, and one that throws an error holding a secret, when each is served, then the client gets that very 429 with its Retry-After header and no stream, then a 500 whose body hides the secret, and no model call is made": pending T4<br>"FR-AG9: given a body whose system and developer messages, tools, context and state hold sentinels, and a start hook that passes the body's messages on as JSON text, when the run is served, then the messages reach the model only inside a user part, never as system content, the tools, context and state reach no model call, and the model sees exactly the agent's tools": pending T4<br>"given the types of the start hook, when an application writes one, then it may be async, sees whether it resumes, and must give a string input": pending T4 |
| `packages/ag-ui/test/usage/keep-a-conversation-across-runs.test.ts` | 0 / 2 | "given a handler with a conversation store and a start hook that names each user's conversation, when the same user asks twice on a thread, then the second model call sees the first exchange, and another thread or an anonymous visitor starts afresh": pending T4<br>"given a run that paused on an approval, when a resume hook passes on start's answer with another conversation id, then the resumed run still appends to the conversation of the run it resumes and to no other": pending T4 |
| `packages/ag-ui/test/usage/map-run-events-with-agui-events.test.ts` | 0 / 5 | "given the events of a run that streams text, calls a tool and answers, when aguiEvents maps them twice, then both results are equal and each message, tool call and step is closed before the next one opens": pending T4<br>"given runs that stop on max_steps, fail on a provider error, or report no usage, when they are mapped, then RUN_FINISHED says cancelled with the stop reason, RUN_ERROR carries a generic message and the code, and an estimated usage stays out of the totals": pending T4<br>"given a stored event log whose run.error has no code, when it is replayed through aguiEvents, then RUN_ERROR says only that the run failed and nothing follows it": pending T4<br>"given a reply that afterModel denies and a tool call that beforeTool denies, when the runs are mapped, then only a reply with text that afterModel rejected is marked lugos.discarded, and the denied tool call gets a result with the reason": pending T4<br>"given the stored events of a run paused on an approval, and of another paused by beforeModel, when aguiEvents maps them, the first with its recorded expiry, then each RUN_FINISHED lists one interrupt per request with its id, reason, expiry and effect, and neither carries the instructions of the agent": pending T4 |
| `packages/ag-ui/test/usage/record-approval-requests.test.ts` | 0 / 2 | "given a run that interrupts on two tool calls, when it is served with an interrupts hook, then the hook gets both requests and the request context, and RUN_FINISHED lists one interrupt per request with its recorded expiry and effect, after the approval cards": pending T4<br>"FR-AG5: given a run that interrupts with an approval card per request, served with an interrupts hook that fails and then with no interrupts hook at all, when the run interrupts, then the stream ends with RUN_ERROR interrupt_not_recorded and shows neither an interrupt nor an approval card": pending T4 |
| `packages/ag-ui/test/usage/resume-a-run-from-the-clients-answers.test.ts` | 0 / 6 | "given a run that paused on an approval, when the client sends its approval as a new AG-UI run, then the resume hook gives the stored run and the approvals, the same lugos run goes on with its tool call, and the stream ends with the answer; an unknown interrupt gets the hook's own 409 as is": pending T4<br>"given a run that paused on an approval, when the user cancels it in the page, then the tool does not run, the model receives the denial with its reason, and the run ends with its answer": pending T4<br>"given a resumed run that pauses again, when it is served, then the interrupts hook receives the request context of the resume, so the new request is bound to the user who answered": pending T4<br>"given a resume hook that finds requests still waiting for another answer, when it returns them as pending, then the client reads RUN_STARTED and an interrupt outcome listing them with their expiry, and no model call is made": pending T4<br>"given a resume that agent.run refuses, such as a per-run model with another id, when it is served, then the handler awaits release before answering 500, still answers 500 when release fails, and never calls release once the run started": pending T4<br>"given a handler without a resume hook, or a resume hook that throws, when a body with resume entries comes in, then the client gets 400 or a generic 500 and nothing runs": pending T4 |
| `packages/ag-ui/test/usage/serve-a-durable-run.test.ts` | 0 / 3 | "given a start hook that returns a save port as durable, when a client starts a run, then the run is saved as created before the client reads RUN_STARTED": pending T4<br>"given a durable run that paused but whose requests were never recorded, when the client sends a resume and the hook answers unrecorded, then the interrupts hook records them with this request, the client reads the interrupt outcome, and no model call is made": pending T4<br>"given a durable run whose process died while a write tool ran, when the client resumes it from its last checkpoint, then the client reads an outcome_unknown interrupt with the idempotency key the tool received, and the tool does not run again": pending T4 |
| `packages/ag-ui/test/usage/serve-an-agent-to-an-ag-ui-client.test.ts` | 0 / 3 | "given an agent served by aguiHandler, when a client posts a RunAgentInput, then it reads an SSE stream of one-line data frames from RUN_STARTED with the client's ids to RUN_FINISHED with the answer and the run's total usage": pending T4<br>"FR-AG7: given bodies that are not JSON or not a RunAgentInput, resume entries sent to a handler without a resume hook, and a valid body whose start gives no input, when each is posted, then each response is 400 and not an event stream, no model call is made, and start and resume are never called for the invalid bodies": pending T4<br>"given a body with an empty resume list and keys lugos does not know, when it is posted, then it starts a new run and start sees the whole body": pending T4 |
| `packages/ag-ui/test/usage/show-tool-results-as-activities.test.ts` | 0 / 1 | "given an activities function that renders forecast results, when a run calls forecast and clock, then exactly one weather card follows the forecast result, and the summary comes right before RUN_FINISHED": pending T4 |
| `packages/ag-ui/test/usage/stop-a-run-when-the-client-leaves.test.ts` | 0 / 1 | "given a new run and a resumed run, when the client aborts the request or cancels the response body, then the new run stops: its model call is aborted and the stream ends with RUN_FINISHED cancelled, stopReason aborted; and the approved resume still finishes: its tool completes, its next model call is not aborted, and it ends with end": pending T4 |
| `packages/context/test/acceptance/compaction.test.ts` | 3 / 3 | — |
| `packages/context/test/acceptance/redaction-first-call.test.ts` | 1 / 1 | — |
| `packages/context/test/acceptance/redaction.test.ts` | 2 / 2 | — |
| `packages/context/test/acceptance/tool-selection.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/keep-a-long-run-inside-the-context-window.test.ts` | 2 / 2 | — |
| `packages/context/test/usage/offer-only-the-tools-a-step-needs.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/redact-what-a-model-call-sends.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/abort-hooks.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/answer-channel.test.ts` | 7 / 7 | — |
| `packages/core/test/acceptance/answers-and-tool-errors.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/budgets.test.ts` | 8 / 8 | — |
| `packages/core/test/acceptance/cancellation.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/configuration.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/conversation.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/durable-runs.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/elicitation.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/held-text.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/incomplete-replies.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/interrupt-resume.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/long-run.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/middleware.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/per-run-model.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/prepare-model.test.ts` | 7 / 7 | — |
| `packages/core/test/acceptance/provider-data.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/recovery.test.ts` | 9 / 9 | — |
| `packages/core/test/acceptance/returned-ask.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/run-handle.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/structured-output.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/text-run.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-loop.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/tool-not-offered.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-usage.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/usage-details.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/failed-save-usage.test.ts` | 1 / 1 | — |
| `packages/core/test/unit/interrupt-order.test.ts` | 3 / 3 | — |
| `packages/core/test/unit/prepare-model.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/transition.test.ts` | 1 / 1 | — |
| `packages/core/test/unit/unsaved-usage.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/answer-with-a-tool.test.ts` | 5 / 5 | — |
| `packages/core/test/usage/approve-a-tool-call-and-resume.test.ts` | 8 / 8 | — |
| `packages/core/test/usage/ask-the-user-a-question.test.ts` | 3 / 3 | — |
| `packages/core/test/usage/cancel-a-run.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/continue-a-conversation.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/end-a-run-with-an-answer-tool.test.ts` | 5 / 5 | — |
| `packages/core/test/usage/guard-steps-with-middleware.test.ts` | 7 / 7 | — |
| `packages/core/test/usage/handle-a-run-that-stops-early.test.ts` | 9 / 9 | — |
| `packages/core/test/usage/keep-provider-data-between-model-calls.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/limit-the-tokens-of-a-run.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/make-a-run-durable.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/read-the-cache-and-reasoning-tokens-of-a-run.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/return-structured-output.test.ts` | 2 / 4 | "given a schema library value that gives both a validator and its JSON Schema, when it is the output, then its draft-2020-12 JSON Schema is sent and the output is typed from it": ts-only: a schema library value converted through Standard JSON Schema, and an output type inferred from it; a Python `OutputSchema` takes the JSON Schema and the validator as they are<br>"given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused": ts-only: a Standard JSON Schema conversion that gives a non-object, and a compile-time error for a schema without a validator; a Python `OutputSchema` requires both, which pyright checks |
| `packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/run-with-the-users-own-model.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/search-documents-through-a-vector-port.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/stream-a-run-to-a-client.test.ts` | 4 / 4 | — |
| `packages/core/test/usage/transcribe-a-voice-message.test.ts` | 1 / 1 | — |
| `packages/elysia/test/acceptance/ask.test.ts` | 0 / 3 | "FR-ASK6: given the plugin with approvals (memory store, fixed clock at 2200-01-01, canAnswer true) and an agent with askTool() and endOn: 'answer'; a run interrupted by ask; a run interrupted by a tool approval; a run whose reply calls ask and a tool that needs approval, when the client resumes the first, as its asker, with { action: 'accept', content } valid against the schema; raw resumes send a bare content object, content with a wrong type, a missing required property, an extra property, a value outside an enum, and an { answer: 'approved' } payload; and, for the approval request, { action: 'accept', content }; the third run is resumed with an answer to its approval request only, then the valid resume runs ask once, the model receives { action: 'accept', content }, and the run ends with success and the answer value as result; each invalid resume gets 400; the records stay pending, the runs are not claimed and no tool runs; the partial resume streams an interrupt outcome listing the pending elicitation with reason: 'elicitation' and its responseSchema": pending T5<br>"FR-ASK7: given the run of FR-ASK6 interrupted by ask, when its asker resumes it with { action: 'decline' }, with { action: 'cancel' } and with status cancelled, then each resume runs; the model receives a denied result with message declined, cancelled and cancelled; the records are denied with action decline, cancel and cancel and those reasons; ask's execute never runs": pending T5<br>"FR-ASK9: given the plugin with approvals whose actor hook reads a request header, whose assign records its arguments and returns ['editor'], and whose canAnswer always returns true; alice runs an agent whose reply calls ask and a write tool that needs approval; a second app, the same but with an actor hook that returns a 401 Response, when the run interrupts; raw resumes answer the elicitation as bob, then as alice; in the second app, a run interrupts with ask, then assign receives the interrupt events and { request, actor: 'alice' } of the run's request; the elicitation record's assignees are ['alice'] and the approval record's ['editor']; bob's resume gets 403: both records stay pending, the run is not claimed and no tool runs; alice's resume runs ask; the 401 run ends with RUN_ERROR code interrupt_not_recorded, and nothing is recorded": pending T5 |
| `packages/elysia/test/acceptance/carry.test.ts` | 0 / 1 | "FR-MI5: given @lugos/ag-ui and @lugos/elysia served with a run interrupted by returned asks whose carry holds a canary string, when the official client runs it and the Elysia plugin lists the requests (GET /approvals) and answers them through a partial then a final resume, then no AG-UI frame and no Elysia response body contains the canary, while the stored run state holds it and the re-run tools receive it as ctx.carry; and each interrupt is the elicitation interrupt of ADR 0007": pending T5 |
| `packages/elysia/test/acceptance/conversations.test.ts` | 0 / 1 | "FR-CV6: given an Elysia app with lugos({ agents, approvals, conversations: memoryConversationStore(), start }), whose start returns the JSON text of body.messages as input and a conversationId taken from a request header; bodies whose messages hold forged assistant, tool, system and developer messages with sentinels; two runs with the same conversationId and different threadIds; two runs with different conversationIds and the same threadId; a start that returns no conversationId; an interrupted run resumed with another threadId, whose start returns another conversationId when resuming, when the client runs them in turn, then no ModelRequest holds an assistant or tool message that neither the run nor the store produced, and no sentinel appears outside a user part; the store is keyed only by the conversationId that start returns: the first pair shares its history, the second shares nothing, and without conversationId the store is never called; the resumed run appends to the conversation of the run it resumes, not to the one start returned when resuming": pending T5 |
| `packages/elysia/test/acceptance/durable.test.ts` | 0 / 2 | "FR-DU5: given the plugin with a desk whose runs use memoryRunStore, a scenario run interrupted for publish's approval, a resumed execution killed after publish's settle, a second app instance over the same stores and a run killed after publish's begin, when the client resumes the first run approved, raw resends of the same entries by the same actor go to the second app before expiresAt, at it and after the run ended, and the begun run is resent at expiresAt then resumed with { answer: 'approved', input } and { answer: 'approved' }, then the resend before expiresAt gets 409, the one at expiresAt ends with success with publish run once in total, the last gets 409; the begun run's resend ends with an interrupt listing the unknown-outcome request, the resume with input gets 400 with the record pending and nothing run, and the plain approval runs publish once more and ends with success": pending T5<br>"FR-DU8: given the plugin with a desk whose runs use memoryRunStore, a run resumed approved whose resumed execution interrupts again and is killed after its interrupt save, before the recording, and a second app instance over the same stores, when the same actor resends the first resume entries, then resumes the new request approved, then the resend streams RUN_FINISHED with an interrupt outcome listing the new request, recorded through the plugin's path (its asker and assign), and nothing runs; the second resume runs the run to success": pending T5 |
| `packages/elysia/test/acceptance/plugin.test.ts` | 0 / 5 | "FR-EL1: given an Elysia app using lugos({ agents: { reader }, start }) with a scripted agent under the suite-wide denyNetwork, when the client runs reader on Bun and on Node, then the subscriber receives every event from RUN_STARTED to RUN_FINISHED with outcome success, the assistant message equals the scripted text and denyNetwork records 0 attempts": pending T5<br>"FR-EL2: given through the plugin a new run streaming until aborted, the same run raw, a raw resumed run whose approved tool waits on a latch and a new run interrupting while assign waits on a latch, when the client aborts, the reader cancels the body, the resumed request aborts after the tool started and the interrupting request aborts, then the new runs stop with no later model or tool call, the resumed run completes its tool once, makes its next model call and ends, and the interrupt is stored pending": pending T5<br>"FR-EL3: given a write tool needing approval, approvals with a memory store, a clock at 2200-01-01, assign to editor with a time to live, canAnswer true for editor, and a start returning a per-run model and a context marker when resuming, when the client runs it, then again with a new runId and the buildResumeArray entries approving an edited input as editor, then the interrupt has the requestId and the record expiresAt in ISO 8601, the second run has the new runId and the first lugos runId, uses the per-run model and the marker, runs the tool once with the edited input, ends with success, and the record is edited by editor": pending T5<br>"FR-EL4: given an interrupted run with two requests, when raw resumes come from an unauthenticated caller naming an unknown id, name an unknown id, mix two runs, carry an invalid payload, come from an actor whom canAnswer refuses for one entry, answers yes, throws, or allows to approve but not to edit while one entry edits, meet a start returning 429, then a valid one, then they get 401, 404, 400, 400, 403, 403, 500, 403 and 429 with both records pending and no tool run, and the valid resume runs the tools and ends with success": pending T5<br>"FR-EL5: given interrupted runs with two requests and with one, and a second store holding a record whose run state is missing, when raw resumes answer one of two, answer twice concurrently, answer differently, cancel, answer after the time to live, post to another agent’s route then to the run’s own, answer the record without a run state, and a new-run body repeats the AG-UI and lugos run ids, then the partial resume lists only the unanswered request, one concurrent resume streams and the other gets 409 with each tool run once, the different answer gets 409, the cancelled and late runs give the model cancelled and expired, the other agent’s route gets 404 writing nothing with no tool run and the own route then runs the tool once, the missing run state gets 404, and the forged body starts a new lugos run leaving the records unchanged": pending T5 |
| `packages/elysia/test/acceptance/refusals.test.ts` | 0 / 2 | "FR-FU8: given the Elysia plugin with approvals.onRefusal and resumes it refuses before the desk (a record of another agent's run 404, each refusal of the resume plan 400, 403, 404 and 409, a refusal by canAnswer 403), resumes refused by the desk, by the caller's actor or start Response, by a throwing canAnswer (500), or accepted, then onRefusal given as a non-function, when the resumes are posted and the plugin is built, then onRefusal is called once per pre-desk refusal, before the response, with status, actor, runId when one run is known and the answers' requestIds; it is not called for the others; without onRefusal every response is as today; a non-function onRefusal is refused when the plugin is built, as a missing required hook is": pending T5<br>"FR-FU9: given onRefusal that throws, and one that rejects, when a resume is refused before the desk, then the plugin answers 500 (the desk is not called)": pending T5 |
| `packages/elysia/test/acceptance/release.test.ts` | 0 / 1 | "FR-RV4: given the plugin with approvals; a run interrupted for approval; a start that, when resuming, first returns a per-run model with another id, then the agent's, when a resume is sent, then the same resume again, then a third time after the run ended, then the first gets 500 and leaves the answers recorded and the run unclaimed; the second streams, the tool runs once, and the run ends with success; the third gets 409, and the tool has run once": pending T5 |
| `packages/elysia/test/unit/resume.test.ts` | 0 / 2 | "rebuilds a tool request with its call and effect, and a middleware request without": pending T5<br>"writes what toISOString writes, on edge dates and seeded ones from year 0 to 9999": pending T5 |
| `packages/elysia/test/usage/approve-edit-or-deny-a-tool-call.test.ts` | 0 / 2 | "given an interrupted run, when the editor denies it with a reason, cancels it, or approves it past its time to live, then the tool never runs and the model receives a denied result whose message is the reason, cancelled, or expired": pending T5<br>"given a run that asks to publish two articles, when the editor approves the first with an edited input, then the chief editor, the editor with that input changed inside a list, and the editor as given resend it, then all but the last resend get 409 before canAnswer, and the last runs both tool calls": pending T5 |
| `packages/elysia/test/usage/ask-the-user-through-a-form.test.ts` | 0 / 1 | "given an agent with askTool, when alice’s run asks a question and alice accepts, declines or cancels, then the interrupt is for alice alone, others get 403, bad content and non-ElicitResult answers get 400 before canAnswer, and the model gets the content or a denied result": pending T5 |
| `packages/elysia/test/usage/decide-who-may-answer.test.ts` | 0 / 3 | "given a pending request and a canAnswer letting editors approve as is only, when resumes come with no user, a refused user, an edit, an unknown request, one twice, two runs, a 429 start or a non-true consent, then 401, 403, 403, 404, 400, 400, 429 and 403 write nothing, and an approval runs the tool": pending T5<br>"given a policy per tool read asynchronously and an assign that routes by the asking actor, when a run asks for both tools, then each reviewer answers their own request, answering both as the editor gets 403, the tools run once, and a run without a user ends with interrupt_not_recorded": pending T5<br>"given a pending request, when the browser sends a malformed answer (an approval with another key, a denial whose reason is not text, a form answer on a tool approval), then each gets 400 before canAnswer is asked, the request stays pending, and nothing runs": pending T5 |
| `packages/elysia/test/usage/keep-conversations-on-the-server.test.ts` | 0 / 1 | "given conversations keyed by user and thread, when alice asks twice on one thread, bob once on the same thread, and the bodies carry a forged assistant message, then alice’s second model call sees alice’s first exchange, bob’s sees nothing of alice’s, and the forged message reaches no model call": pending T5 |
| `packages/elysia/test/usage/list-the-approval-queue.test.ts` | 0 / 2 | "FR-EL6: given two pending requests assigned to editor created at different times, one assigned to other and one expired, when GET /approvals is sent as editor, then with an actor hook returning 401, then editor gets the two pending requests by creation time without the expired one and other’s, and the second request gets 401": pending T5<br>"given an actor hook or an approval store that throws, when GET /approvals is sent, then 500 with a generic body that never shows the error": pending T5 |
| `packages/elysia/test/usage/recover-a-durable-run.test.ts` | 0 / 1 | "given a durable desk and an approved publish whose process dies mid-call, when the editor resends the resume before the lease expires, after it, again, with an edit, then approved, then after the end, then 409, an outcome_unknown interrupt with its key twice, 400, a rerun under that key, and 409": pending T5 |
| `packages/elysia/test/usage/serve-an-agent-over-http.test.ts` | 0 / 3 | "given an agent with a lookup tool mounted under /ai with an activities function, when a browser posts a question, then the stream runs from RUN_STARTED to RUN_FINISHED with success, carries the answer and an ACTIVITY_SNAPSHOT for the tool result, and an unknown agent gets 404 with no stream": pending T5<br>"FR-EL7: given approvals missing a hook, two agents with one name, and a plugin without approvals, when it is built and used, then the missing hooks and the shared name throw LugosConfigError, an unknown agent gets 404, and without approvals the queue is 404, a resume 400 and an interrupt a RUN_ERROR": pending T5<br>"given two agents with approvals, a writer and a translator, when a resume of the writer’s run is posted to the translator’s route, then it gets 404, the request stays pending and no tool runs; the same resume on the writer’s route runs the writer’s tool": pending T5 |
| `packages/elysia/test/usage/wrap-the-approval-desk.test.ts` | 0 / 1 | "given a desk wrapped with a publishing freeze that refuses every answer as forbidden, desks that refuse an answer as invalid, find the record gone (missing) or meet another writer first (conflict), and a desk that no longer holds the run’s state, when the editor approves, then 403, 400, 404, 409 and 404 with nothing run; once the freeze is lifted, the same approval runs the tool": pending T5 |
| `packages/evals/test/acceptance/cases-from-runs.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/comparison.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/default-report.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/feedback.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/heuristics.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/judges.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/online.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/trajectory.test.ts` | 2 / 2 | — |
| `packages/evals/test/acceptance/trials.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/check-that-citations-were-retrieved.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/compare-a-new-version-with-the-last-report.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/compare-two-versions-with-a-pairwise-judge.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/forbid-sources.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/gate-ci-on-thresholds.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/grade-answers-with-a-judge-model.test.ts` | 3 / 3 | — |
| `packages/evals/test/usage/keep-scores-as-feedback-records.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/measure-a-flaky-agent-over-several-trials.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/read-a-golden-set-from-jsonl.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/render-a-report-as-markdown.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/run-a-golden-set-and-read-its-report.test.ts` | 5 / 5 | — |
| `packages/evals/test/usage/score-abstention.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/score-answers-against-the-expected-output.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/score-production-runs-in-the-background.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/score-the-tool-calls-of-a-run.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/validate-structured-output.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/write-a-scorer-of-your-own.test.ts` | 3 / 3 | — |
| `packages/governance/test/acceptance/audit.test.ts` | 4 / 4 | — |
| `packages/governance/test/acceptance/encrypted.test.ts` | 4 / 4 | — |
| `packages/governance/test/acceptance/key-rotation.test.ts` | 1 / 1 | — |
| `packages/governance/test/acceptance/sealed-not-json.test.ts` | 1 / 1 | — |
| `packages/governance/test/acceptance/stores.test.ts` | 6 / 6 | — |
| `packages/governance/test/acceptance/wrappers.test.ts` | 7 / 7 | — |
| `packages/governance/test/usage/audit-who-decided-what.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/keep-tenants-apart-and-forget-a-subject.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/keep-your-keys-in-a-key-ring.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/seal-stored-content-with-your-keys.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/type-a-store-adapter-as-a-managed-store.test.ts` | 2 / 2 | — |
| `packages/governance/test/usage/write-audit-entries-as-json-lines.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/approval-effect.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/approvals.test.ts` | 2 / 2 | — |
| `packages/hitl/test/acceptance/ask.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-config.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-runs.test.ts` | 7 / 7 | — |
| `packages/hitl/test/acceptance/kill-points.test.ts` | 4 / 4 | — |
| `packages/hitl/test/acceptance/managed-stores.test.ts` | 8 / 8 | — |
| `packages/hitl/test/acceptance/task-status.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/answer-an-approval-request.test.ts` | 4 / 4 | — |
| `packages/hitl/test/usage/approve-a-tool-call-later.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/ask-the-user-a-question.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/check-a-form-and-its-answer.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts` | 27 / 27 | — |
| `packages/hitl/test/usage/let-unanswered-requests-expire.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/list-a-reviewers-queue.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/record-approval-requests.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/report-a-run-as-a-task.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/survive-a-process-restart.test.ts` | 1 / 1 | — |
| `packages/mcp/test/conformance/fixture.test.ts` | 0 / 1 | "FR-CF1: given a vendored fixture of the 2026-07-28 client scenarios and their checks, with its source (@modelcontextprotocol/conformance 0.2.0-alpha.12, requirements/2026-07-28.yaml and each scenario’s checks), when the fixture is read, then it lists the seven non-auth scenarios as applicable, each with the criterion whose test ports it and its checks, and every other required scenario as not applicable with its reason": pending T6 |
| `packages/mcp/test/conformance/http-headers.test.ts` | 0 / 1 | "FR-CF4: given the http-standard-headers, http-custom-headers and http-invalid-tool-headers scenarios reproduced on the official server SDK, when connectMcp connects and runs call the tools, then every check holds on the recorded raw requests’ headers and the tools with invalid header declarations are not among the listed tools": pending T6 |
| `packages/mcp/test/conformance/json-schema-ref.test.ts` | 0 / 1 | "FR-CF5: given the json-schema-ref-no-deref scenario, a tool whose inputSchema holds a $ref to a URL, when connectMcp lists it and a run’s model receives and calls it, then the model’s tool definition holds the $ref unchanged and no request is made to its URL, as the recorded requests and denyNetwork show": pending T6 |
| `packages/mcp/test/conformance/request-state.test.ts` | 0 / 1 | "FR-CF3: given the sep-2322-client-request-state scenario, reproduced on the server, when runs are resumed approved, two of them in parallel, then every check of the scenario holds: the exact requestState echo, a new id, no requestState when absent, the parallel retries isolated, an answer without resultType never retried; that answer ends the call tool_failed": pending T6 |
| `packages/mcp/test/conformance/tools-call.test.ts` | 0 / 1 | "FR-CF2: given the tools_call and request-metadata scenarios reproduced on the official server SDK, when connectMcp connects and a run calls a tool, then every check of both scenarios in the fixture holds on the recorded requests and results": pending T6 |
| `packages/mcp/test/unit/distinct-ids.test.ts` | 0 / 1 | "tags request ids and cancellations, restores response ids, and passes everything else through to the inner transport": pending T6 |
| `packages/mcp/test/unit/rounds.test.ts` | 0 / 2 | "ends with tool_failed for a carry lugos did not write": pending T6<br>"ends with input_invalid when an approved answer has no content": pending T6 |
| `packages/mcp/test/unit/tools.test.ts` | 0 / 1 | "keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool": pending T6 |
| `packages/mcp/test/usage/abort-a-tool-call.test.ts` | 0 / 1 | "FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is aborted, then the tools/call request’s signal is aborted and the run ends aborted": pending T6 |
| `packages/mcp/test/usage/answer-a-server-question.test.ts` | 0 / 2 | "FR-MCP6: given a server whose tool asks one form question with a requestState, when a new connection resumes the run from JSON approved, then it ends end, the retry carries the answer under its key with that requestState and its own JSON-RPC id, and a resume after the state expired gives tool_failed": pending T6<br>"FR-MCP8: given a resumed approval whose content fails the server’s form (written to the state without the desk), when the run resumes, then the model receives an input_invalid error and no retry is sent; resumed denied with a reason instead, the model receives a denied error carrying that reason and the server is not called again": pending T6 |
| `packages/mcp/test/usage/connect-to-a-server.test.ts` | 0 / 5 | "FR-MCP1: given a server listing three tools over two pages, one with an outputSchema, when connectMcp connects with headers and a prefix and a run calls it, then tools are prefixed with the server’s descriptions and inputSchemas, the model gets the structuredContent as is, and requests carry headers": pending T6<br>"given an IdGen and the url given as a URL object, when two connections are made, then every request goes to that URL and each connection tags every JSON-RPC request id with its own lugos-<id>: prefix": pending T6<br>"given a closed connection, when a run calls one of its tools, then the model receives a tool_failed error and nothing is sent to the server": pending T6<br>"given options lugos cannot use (maxRounds 0, negative or fractional, a URL that does not parse), when connectMcp is called, then it rejects with LugosConfigError and sends nothing": pending T6<br>"given the types of @lugos/mcp, when an application writes its options, then fetch and url are required and the connection holds plain core Tools": pending T6 |
| `packages/mcp/test/usage/decide-effects-and-approval.test.ts` | 0 / 2 | "FR-MCP2: given a server declaring each combination of annotations, when connectMcp lists it with each trust, effects and needsApproval, then untrusted tools are external, trusted ones follow their hints, effects wins, an unknown effects key is refused, and hooks see McpToolInfo without the prefix": pending T6<br>"given the McpToolInfo type, when an option reads it, then the name is a string and the annotations are always present, possibly empty": pending T6 |
| `packages/mcp/test/usage/follow-rounds-of-questions.test.ts` | 0 / 2 | "FR-MCP7: given servers asking two questions at once, a bare requestState, too many rounds, a URL-mode question, a sampling request and a nested form, when runs answer each interrupt, then questions come in key order and go back under their keys, the bare state is retried, the rest give tool_failed": pending T6<br>"given a server that keeps answering input_required and no maxRounds, when a run calls its tool, then lugos sends 10 rounds and the 11th input_required ends the tool call with tool_failed": pending T6 |
| `packages/mcp/test/usage/handle-an-unavailable-server.test.ts` | 0 / 1 | "FR-MCP9: given a fresh module scope, a server that speaks only 2025-11-25 and an unreachable URL (a fetch that rejects), when @lugos/mcp is imported and connectMcp is called, then the import adds no globalThis key, starts no timer and calls no fetch; both connections reject with LugosError code mcp_unavailable; the only fetch called is the caller’s": pending T6 |
| `packages/mcp/test/usage/keep-tool-names-apart.test.ts` | 0 / 1 | "FR-MCP3: given a tool named a.b, a prefix making a name over 64 characters and a name listed twice, when connectMcp lists them, then each throws LugosConfigError naming the tool; a.b dropped by include and a 64-character name connect, and a clash with a local tool makes defineAgent throw": pending T6 |
| `packages/mcp/test/usage/read-tool-results.test.ts` | 0 / 3 | "FR-MCP4: given tools returning structuredContent, only content, isError: true, and one whose server handler throws, when a run calls them, then the model receives the structured content, the content array, a tool_failed error with the isError text, and a tool_failed error with the handler’s error message, and the run ends end": pending T6<br>"given a model that calls a tool with arguments that are not a JSON object, when the run executes it, then the model receives an input_invalid error and nothing is sent to the server; an object reaches the handler of a tool registered with an input schema as its arguments": pending T6<br>"given isError results with several text parts and with an image only, when a run calls them, then the model receives tool_failed errors whose message is the text parts on separate lines, or a fixed message when there is no text": pending T6 |
| `packages/mcp/test/usage/recover-a-question-in-a-durable-run.test.ts` | 0 / 1 | "FR-MCP10: given a durable run on the hitl desk whose external MCP tool asks once, approved, and a process killed after the retry’s begin, when a second process resumes it, then it ends interrupted with an unknown-outcome request, the server ran the tool twice, and only the run record holds the carry": pending T6 |
| `packages/models/test/acceptance/cached-model-keys.test.ts` | 2 / 2 | — |
| `packages/models/test/acceptance/cached-model.test.ts` | 15 / 15 | — |
| `packages/models/test/acceptance/cached-prompt-source.test.ts` | 23 / 23 | — |
| `packages/models/test/acceptance/fallback-model.test.ts` | 20 / 20 | — |
| `packages/models/test/acceptance/model-port-contract.test.ts` | 1 / 1 | — |
| `packages/models/test/acceptance/prompt-cache-keys.test.ts` | 3 / 3 | — |
| `packages/models/test/acceptance/rate-limited.test.ts` | 5 / 5 | — |
| `packages/models/test/acceptance/routed-model.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/fall-back-to-another-model.test.ts` | 3 / 3 | — |
| `packages/models/test/usage/read-a-prompt-through-a-cache.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/replay-a-cached-reply.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/route-each-model-call-to-a-model-you-choose.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/wait-for-your-rate-limiter.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/carrier.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/conventions.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/disabled.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-event.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-redact.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/metrics.test.ts` | 3 / 3 | — |
| `packages/otel/test/acceptance/prompt-and-usage.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/redact.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/tool-usage.test.ts` | 1 / 1 | — |
| `packages/otel/test/unit/fold.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/attach-caller-identity.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/propagate-trace-context.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/read-run-outcomes-from-spans.test.ts` | 5 / 5 | — |
| `packages/otel/test/usage/record-evaluation-results.test.ts` | 2 / 2 | — |
| `packages/otel/test/usage/record-message-content.test.ts` | 2 / 2 | — |
| `packages/otel/test/usage/record-prompt-and-token-details.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/redact-recorded-content.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/trace-agent-runs.test.ts` | 3 / 3 | — |
| `packages/otel/test/usage/use-a-traced-agent-like-any-agent.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/acceptance/auth.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/acceptance/cache-hints.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/chat.test.ts` | 8 / 8 | — |
| `packages/provider-http/test/acceptance/contract.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/embedding.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/endpoint.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/acceptance/error-codes.test.ts` | 6 / 6 | — |
| `packages/provider-http/test/acceptance/messages.test.ts` | 13 / 13 | — |
| `packages/provider-http/test/acceptance/responses-cache-writes.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/responses-schema.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/responses.test.ts` | 15 / 15 | — |
| `packages/provider-http/test/acceptance/transcription.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/conformance/live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/conformance/responses-live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/endpoints/caller-identity.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/endpoints/credentials.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/usage/add-body-fields-to-model-calls.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/usage/branch-on-why-a-model-call-failed.test.ts` | 2 / 2 | — |
| `packages/provider-http/test/usage/cancel-a-model-call.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/usage/configure-the-provider.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/usage/connect-a-messages-endpoint.test.ts` | 7 / 7 | — |
| `packages/provider-http/test/usage/connect-an-agent-to-a-chat-endpoint.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/usage/connect-an-open-responses-endpoint.test.ts` | 7 / 7 | — |
| `packages/provider-http/test/usage/embed-texts.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/usage/handle-endpoint-failures-and-retries.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/usage/read-a-streamed-chat-reply.test.ts` | 7 / 7 | — |
| `packages/provider-http/test/usage/run-with-a-key-per-user.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/usage/send-a-conversation-to-a-chat-endpoint.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/usage/supply-credentials-at-each-request.test.ts` | 8 / 8 | — |
| `packages/provider-http/test/usage/transcribe-audio.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts` | 2 / 2 | — |
| `packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts` | 1 / 1 | — |
| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 5 / 5 | — |
| `packages/rag/test/usage/cite-only-retrieved-passages.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/give-the-model-a-search-tool.test.ts` | 4 / 4 | — |
| `packages/rag/test/usage/index-documents.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts` | 3 / 3 | — |
| `packages/rag/test/usage/retrieve-passages.test.ts` | 5 / 5 | — |
| `packages/testing/test/contracts/lifecycle-cases.test.ts` wave 2 | 6 / 6 | — |
| `packages/testing/test/contracts/listable-vector-port-cases.test.ts` wave 2 | 4 / 4 | — |
| `packages/testing/test/contracts/model-port-cases.test.ts` wave 1 | 9 / 9 | — |
| `packages/testing/test/contracts/prompt-source-cases.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/contracts/run-store-contract.test.ts` wave 1 | 1 / 1 | — |
| `packages/testing/test/contracts/store-cases.test.ts` wave 2 | 5 / 5 | — |
| `packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts` wave 2 | 13 / 13 | — |
| `packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts` wave 1 | 10 / 10 | — |
| `packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts` wave 2 | 10 / 10 | — |
| `packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts` wave 1 | 11 / 11 | — |
| `packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts` wave 2 | 18 / 18 | — |
| `packages/testing/test/usage/draw-repeatable-random-values.test.ts` wave 1 | 3 / 3 | — |
| `packages/testing/test/usage/forbid-network-access-in-tests.test.ts` wave 1 | 6 / 6 | — |
| `packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts` wave 2 | 3 / 3 | — |
| `packages/testing/test/usage/pin-the-clock-and-ids.test.ts` wave 1 | 2 / 2 | — |
| `packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/replay-recorded-http-exchanges.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/script-a-model.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/search-documents-without-an-embedding-model.test.ts` wave 2 | 5 / 5 | — |
| `packages/tools/test/acceptance/agent-tool.test.ts` | 5 / 5 | — |
| `packages/tools/test/acceptance/retrying.test.ts` | 8 / 8 | — |
| `packages/tools/test/acceptance/todo-tool.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/bound-a-tool-call-in-time.test.ts` | 5 / 5 | — |
| `packages/tools/test/usage/bring-your-own-json-schema.test.ts` | 1 / 2 | "FR-TL5: given a Standard Schema validator with no JSON Schema form, when it is passed alone as input, then defineTool throws LugosConfigError and the type checker refuses it too": ts-only: a Standard Schema validator passed alone, with no Standard JSON Schema form, and a compile-time error for it; a Python `ToolInputSchema` takes the JSON Schema and the validator as they are, both required, which pyright checks |
| `packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts` | 3 / 3 | — |
| `packages/tools/test/usage/declare-a-tool-idempotent.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/define-a-tool-from-a-schema.test.ts` | 2 / 3 | "FR-TL6: given a tool defined from a typed schema, when its execute is written, then its input has the type the schema infers and a wrong use fails type-checking": ts-only: an input type inferred from a schema library value at compile time; a Python `ToolInputSchema[I]` takes its type from its validator, which pyright checks |
| `packages/tools/test/usage/delegate-a-task-to-a-subagent.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/fix-a-refused-tool-definition.test.ts` | 4 / 4 | — |
| `packages/tools/test/usage/plan-a-long-run-with-a-todo-list.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/retry-an-idempotent-tool.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/validate-what-a-tool-returns.test.ts` | 3 / 3 | — |
