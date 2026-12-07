# Usage registry — `@lugos/ag-ui` (M10, D-1)

Written by the T3 writer (task lugos-aj9.3). The fault catalogue is [`scripts/faults/ag-ui.json`](../../../scripts/faults/ag-ui.json) (43 faults); the baseline report, run on the suite before any change, is [`ag-ui.baseline.json`](ag-ui.baseline.json); the report on the final suite is [`ag-ui.writer.json`](ag-ui.writer.json).

## User tasks, exports, guide and usage tests

All usage tests are in [`packages/ag-ui/test/usage/`](../../../typescript/packages/ag-ui/test/usage/). They import lugos only through `@lugos/ag-ui`, `@lugos/core` and `@lugos/testing`, and run offline with fake models.

| User task | Exports used | Guide or README section | Usage test |
|---|---|---|---|
| Serve an agent to an AG-UI client, and know which bodies are refused | `aguiHandler`, `AguiRunInput`, `AguiMessage`, `AguiResumeEntry` | Guide, "A complete program", "The steps" 1 and 3, "Failure cases"; README, "Requests and responses" | `serve-an-agent-to-an-ag-ui-client.test.ts` |
| Decide in `start` who may run what (context, per-run model, refusals) | `aguiHandler`, `AguiHandlerOptions`, `AguiStart`, `AguiStartContext`, `Awaitable` | Guide, "The steps" 2; README, "The handler's options" | `decide-in-start-who-runs-what.test.ts` |
| Map a run's events to AG-UI events without a server | `aguiEvents`, `AguiEventsOptions` | README, "The mapping" | `map-run-events-with-agui-events.test.ts` |
| Record the approval requests of an interrupted run, with approval cards | `aguiHandler`, `AguiActivity`, `AguiRequestContext`, `InterruptEvent`, `RecordedInterrupts` | Guide, "The steps" 4, "Failure cases"; README, "The handler's options" | `record-approval-requests.test.ts` |
| Resume a run from the answers a client sends (resume, pending, release, refusals) | `aguiHandler`, `AguiResume`, `AguiPending`, `AguiPendingRequest`, `AguiRequestContext`, `InterruptEvent` | Guide, "The steps" 5, "Failure cases"; README, "The handler's options" | `resume-a-run-from-the-clients-answers.test.ts` |
| Keep a conversation across AG-UI runs | `aguiHandler`, `AguiStartContext`, `InterruptEvent` | README, "Conversations" | `keep-a-conversation-across-runs.test.ts` |
| Know what happens when the client leaves (new run aborted, resumed run detached) | `aguiHandler`, `InterruptEvent` | Guide, "The steps" 6; README, "Requests and responses" | `stop-a-run-when-the-client-leaves.test.ts` |
| Ask the user to fill a form (elicitation) and resume with the answer | `aguiHandler`, `InterruptEvent` | README, "The mapping", "What reaches the browser" | `ask-the-user-to-fill-a-form.test.ts` |
| Show a rich view for some events (activities) | `aguiHandler`, `AguiActivity` | README, "The handler's options" | `show-tool-results-as-activities.test.ts` |
| Serve a durable run, recover unrecorded requests and an unknown outcome | `aguiHandler`, `AguiUnrecorded`, `AguiRequestContext`, `InterruptEvent` | README, "Durable runs" | `serve-a-durable-run.test.ts` |

**Export coverage** (`check-usage`): `@lugos/ag-ui .: 18/18 used, 0 excluded, 0 missing`. **Exclusions:** none; [`exclusions.json`](../../../typescript/packages/ag-ui/test/usage/exclusions.json) is `{}`.

Tool-only answer mode (`endOn`) and held text (`streamText: 'held'`) are core options (`defineAgent`), documented by the usage tests of `@lugos/core`; their AG-UI effect is shown by the FR-TC7 and FR-HT3 acceptance tests, which must read through the official client, and no usage test of this package repeats them. A cold reader (T6) given only this package's usage tests should therefore not be expected to know these options; the README's "What reaches the browser" states the AG-UI consequence (render `RUN_FINISHED.result`, never `TOOL_CALL_ARGS`).

Criterion IDs carried by usage tests (moved in T4): `FR-AG5` (`record-approval-requests`, test 2), `FR-AG7` (`serve-an-agent-to-an-ag-ui-client`, test 2), `FR-AG8` and `FR-AG9` (`decide-in-start-who-runs-what`, tests 2 and 4).

## Pre-existing tests and their decision

Before: 10 test files, 28 tests (5 acceptance files with 14 tests, 5 unit files with 14 tests). Faults in the baseline: 39 caught, 4 survived.

| File | Case | Decision | Reason | Faults it caught in the baseline | Where they are caught now |
|---|---|---|---|---|---|
| `acceptance/mapping.test.ts` | FR-AG1, FR-AG2, FR-AG3 | kept | Their criteria require the official AG-UI client and the event schema check ("the client completes", "each event passes the schema"); usage tests do not import `@ag-ui/client` (coordinator ruling on C7, T4) | many (see report) | still these tests, and the usage tests |
| `acceptance/handler.test.ts` | FR-AG4, FR-AG6, FR-AG10 | kept | Same reason | many (see report) | still these tests, and the usage tests |
| `acceptance/handler.test.ts` | FR-AG5 | merged (T4, C1) | Strict duplicate; its criterion asks for no client. The ID moved to `record-approval-requests`, test 2 | failed-interrupts-hook-looks-recorded, missing-interrupts-hook-looks-recorded, not-recorded-error-wrong-code, interrupt-activities-sent-when-not-recorded, interrupt-activity-written-before-record, run-error-leaks-error-message, sse-frame-missing-blank-line | `record-approval-requests` (all seven) |
| `acceptance/handler.test.ts` | FR-AG7 | merged (T4, C2) | Its criterion asks for no client. The ID moved to `serve-an-agent-to-an-ag-ui-client`, test 2, which gained the non-JSON body, the missing `threadId` and `messages`, resume entries without a resume hook, and a `start` without input | input-skips-message-without-role, resume-without-hook-runs-new-run, start-without-input-not-refused (and the challenger's c-not-json-body-rejects) | `serve-an-agent-to-an-ag-ui-client`; also `resume-…` and `decide-…` |
| `acceptance/handler.test.ts` | FR-AG8 | merged (T4, C3) | Its criterion asks for no client. The ID moved to `decide-in-start-who-runs-what`, test 2, which now checks the very 429 `Response` (with `Retry-After`) and the generic 500 | none in the catalogue (the challenger's c-start-response-rebuilt) | `decide-in-start-who-runs-what` |
| `acceptance/handler.test.ts` | FR-AG9 | merged (T4, C6) | Its criterion asks for no client. The ID moved to `decide-in-start-who-runs-what`, test 4 (system, developer, tools, context and state sentinels; exact tool list) | input-drops-unknown-keys, sse-frame-missing-blank-line, text-message-not-ended-before-tool-call | `decide-in-start-who-runs-what`; generic ones everywhere |
| `acceptance/answer-channel.test.ts` | FR-TC7, FR-HT3 | kept | Same reasons; the only AG-UI proof of tool-only answer mode and held text | sse-frame-missing-blank-line, step-not-finished-before-next-step, tool-call-end-missing, run-result-dropped, text-message-not-ended-before-tool-call | still these tests, and the usage tests |
| `acceptance/durable.test.ts` | FR-DU4 | kept | Same reasons | outcome-unknown-reason-lost, idempotency-key-dropped, unrecorded-events-dropped and others | still FR-DU4; also `serve-a-durable-run` |
| `acceptance/elicitation.test.ts` | FR-ASK5 | kept | Same reasons | elicitation-reason-lost, elicitation-response-schema-content-optional and others | still FR-ASK5; also `ask-the-user-to-fill-a-form` |
| `unit/entry-point.test.ts` | exports aguiEvents and aguiHandler | kept | Guards that the entry point has exactly two runtime exports; the `api/` snapshot checks types only. Already imports `@lugos/ag-ui` | none | — |
| `unit/handler.test.ts` | refuses a body that is not JSON or not a RunAgentInput with 400, before start | merged | Same bodies, plus a `resume` hook, in `serve-an-agent-to-an-ag-ui-client` ("…then the client gets 400 and neither start nor resume is called") | input-accepts-empty-thread-id, input-skips-message-without-role, sse-frame-missing-blank-line | `serve-an-agent-to-an-ag-ui-client`; FR-AG7 |
| `unit/handler.test.ts` | accepts a body with an empty resume list as a new run, keeping unknown keys for start | merged | Same case in `serve-an-agent-to-an-ag-ui-client` ("…an empty resume list and keys lugos does not know…") | none alone | — |
| `unit/handler.test.ts` | the shared client helper fails when the official client rejects the stream | kept, file renamed `unit/client-helper.test.ts` | Guards the test helper the acceptance tests rely on: a stream the official client rejects must fail them | none | — |
| `unit/handler-hooks.test.ts` | conversations: a new run gets the store and `start`'s conversationId; none without one | rewritten | `keep-a-conversation-across-runs`, first test | conversation-id-falls-back-to-thread-id, sse-frame-missing-blank-line | `keep-a-conversation-across-runs` |
| `unit/handler-hooks.test.ts` | conversations: a resume gets the store and never an id | rewritten | `keep-a-conversation-across-runs`, second test | conversation-id-falls-back-to-thread-id, sse-frame-missing-blank-line | `keep-a-conversation-across-runs` |
| `unit/handler-hooks.test.ts` | the interrupts hook receives the request context of the run that raised the interrupts | rewritten | `resume-a-run-from-the-clients-answers`, second test | sse-frame-missing-blank-line | `resume-a-run-from-the-clients-answers` |
| `unit/handler-hooks.test.ts` | release: awaited before 500, 500 when it fails, never otherwise | rewritten | `resume-a-run-from-the-clients-answers`, fourth and fifth tests | release-never-called, sse-frame-missing-blank-line | `resume-a-run-from-the-clients-answers` |
| `unit/mapping.test.ts` | one interrupt per request, with its recorded expiry and effect | rewritten | `map-run-events-with-agui-events`, fifth test | interrupt-id-is-tool-call-id, interrupt-expires-at-keyed-by-call-id | `map-run-events-with-agui-events`; FR-AG4 and others |
| `unit/mapping.test.ts` | a middleware interrupt has reason approval, no tool call, no effect | rewritten | `map-run-events-with-agui-events`, fifth test | none alone | — |
| `unit/mapping.test.ts` | a failure without a code gets a generic message; object deltas map to nothing | rewritten | `map-run-events-with-agui-events`, third test (the failure); object deltas mapping to nothing is not a user task and no fault plants it | none | — |
| `unit/mapping.test.ts` | ends a message before the next one starts | deleted | Covered by the FR-AG1 order and the first mapping usage test; no fault needs it | text-message-not-ended-before-tool-call | FR-AG1 and 8 more; `map-run-events-with-agui-events` |
| `unit/tracer.test.ts` | a text-only run maps to one step, one message, its usage and a success | deleted | The tracer bullet of M3; FR-AG1 and `serve-an-agent-to-an-ag-ui-client` show the same and more | text-message-not-ended-before-tool-call, sse-frame-missing-blank-line | FR-AG1; usage tests |
| `unit/tracer.test.ts` | is served as SSE frames that the official client reads to the end | deleted | FR-AG1 checks the served frames equal the mapping and the client completes | sse-frame-missing-blank-line | FR-AG1 and every served test |

In T3 no criterion ID moved. In T4, `FR-AG5`, `FR-AG7`, `FR-AG8` and `FR-AG9` moved to usage tests (see above); every other ID (`FR-AG1` to `FR-AG4`, `FR-AG6`, `FR-AG10`, `FR-TC7`, `FR-HT3`, `FR-DU4`, `FR-ASK5`) stays on its acceptance test, and `check-criteria` stays green. No regression test of a fixed defect, contract suite, conformance suite or `denyNetwork` was touched.

After T3: 17 test files, 44 tests (14 acceptance, 2 unit, 28 usage in 10 files).

After T4: 17 test files, 42 tests (10 acceptance, 2 unit, 30 usage in 10 files). Internal tests (importing `src/`): 10 acceptance and the client-helper unit test, before 26.

## Faults

| | Caught | Survived |
|---|---|---|
| Baseline | 39 | 4 |
| Final suite (T3) | 43 | 0 |
| Final suite (T4) | 43 | 0 |
| Challenger's faults on the T4 suite (13, plus a C10 trial fault) | 14 | 0 |

Every fault caught in the baseline is caught in the final suite (FR-USE4). Each of the 43 faults, and each of the challenger's 14, is also caught by at least one usage test. The challenger's run is in [`ag-ui.writer-challenger.json`](ag-ui.writer-challenger.json); the trial fault `c10-new-run-durable-dropped` (a `durable` that `start` returns is dropped for new runs) is caught by all three `serve-a-durable-run` tests and FR-DU4, and is proposed for the catalogue (open item: the catalogue is T2's).

Baseline survivors, now caught by a usage test:

- `input-accepts-unknown-resume-status`, `input-accepts-missing-interrupt-id`: the old tests sent these bodies to a handler without a `resume` hook, which answers 400 anyway. `serve-an-agent-to-an-ag-ui-client` sends them to a handler that has one and checks that neither hook is called.
- `discarded-missing-on-after-model-deny`, `discarded-on-any-hook`: the old tests only had an `afterModel` guide. `map-run-events-with-agui-events` maps an `afterModel` deny of a reply with text (discarded) and a `beforeTool` deny after streamed text (not discarded).

## Coverage

Since main `44883bc`, Vitest resolves `@lugos/*` to `src/`, so the usage tests count toward the Node coverage. `scripts/ci-local.sh test-node` passes with the per-package thresholds (90 % lines, 85 % branches). The usage tests alone cover `packages/ag-ui/src` at 98.83 % lines and 96.96 % branches (Node 22, `vitest run packages/ag-ui/test/usage --coverage`); uncovered: `input.ts` lines 35 and 41, `mapping.ts` line 261, `handler.ts` line 93 (the handler's guard for a run stream that throws, which the core never does on purpose).

## T5 minimality

The minimality report (FR-USE5, main `8efc6c3`) flagged 7 `@lugos/ag-ui` tests that caught no fault on their own, covered no export on their own, and had no recorded reason. Decisions (task lugos-aj9.5):

| Test | Decision |
|---|---|
| `unit/entry-point` (exports aguiEvents and aguiHandler) | Fault added: `min-entry-extra-export` (an extra runtime export in `src/index.ts`; README, API surface). Only this test catches it. |
| `unit/client-helper` (the shared client helper fails when the official client rejects the stream) | Deleted. It tests the test harness and guards no lugos guarantee or fault; the acceptance tests still read every stream through the official client. |
| `usage/ask-the-user-to-fill-a-form` | Its tool now asks from `execute` with `toolElicitation(form, carry)`, and the test also asserts that the carried state reaches no frame and comes back to the tool with the answer. Fault added: `min-returned-ask-carry-sent` (README: "Its carry is server state and reaches no frame"). Only this test catches it. |
| `usage/show-tool-results-as-activities` | Fault added: `min-run-activity-after-terminal` (an activity for an event outside the interrupt path is written after the terminal frame; README, The handler's options, `activities`). Only this test catches it. |
| `usage/stop-a-run-when-the-client-leaves`, its 3 tests | Merged into one test (request abort, body cancel, detached resume), with every assertion kept. Fault added: `min-resume-attached-without-model` (a resume without a per-run model is tied to the request's signal; README, "A resumed run is detached"). Only this test catches it, because FR-AG10's resumes all pass a per-run model. |

Counts: 42 tests before T5 (30 usage, 10 acceptance, 2 unit); 39 after (28 usage, 10 acceptance, 1 unit) in 16 files. Faults ([`ag-ui.final.json`](ag-ui.final.json)): 61 of 61 caught (the 57 of main's final report, plus the 4 `min-` faults). Every fault caught before is still caught. The minimality report regenerated for this package lists 39 tests, with no `**none**` row.

## Defects found in `src/`

None.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F3 (`mapping.ts:261`):** the `default` branch maps the one event the mapping table lists no row for, `object.delta`, to no AG-UI event. The core declares `object.delta` but never emits it (core README, `AgentEvent`), and neither the README nor the guide says what it maps to, so asserting it would invent a guarantee. A defensive default; no fault added, and the usage tests are unchanged (`ag-ui.final.json` stands).
