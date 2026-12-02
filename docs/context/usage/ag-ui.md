# Usage registry — `@lugos/ag-ui` (M10, D-1)

Written by the T3 writer (task lugos-aj9.3). The fault catalogue is [`scripts/faults/ag-ui.json`](../../../scripts/faults/ag-ui.json) (43 faults); the baseline report, run on the suite before any change, is [`ag-ui.baseline.json`](ag-ui.baseline.json); the report on the final suite is [`ag-ui.writer.json`](ag-ui.writer.json).

## User tasks, exports, guide and usage tests

All usage tests are in [`packages/ag-ui/test/usage/`](../../../packages/ag-ui/test/usage/). They import lugos only through `@lugos/ag-ui`, `@lugos/core` and `@lugos/testing`, and run offline with fake models.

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

**Export coverage** (`check-usage`): `@lugos/ag-ui .: 18/18 used, 0 excluded, 0 missing`. **Exclusions:** none; [`exclusions.json`](../../../packages/ag-ui/test/usage/exclusions.json) is `{}`.

Tool-only answer mode (`endOn`) and held text (`streamText: 'held'`) are core options whose AG-UI effect is shown by the FR-TC7 and FR-HT3 acceptance tests; no usage test of this package repeats them.

## Pre-existing tests and their decision

Before: 10 test files, 28 tests (5 acceptance files with 14 tests, 5 unit files with 14 tests). Faults in the baseline: 39 caught, 4 survived.

| File | Case | Decision | Reason | Faults it caught in the baseline | Where they are caught now |
|---|---|---|---|---|---|
| `acceptance/mapping.test.ts` | FR-AG1, FR-AG2, FR-AG3 | kept | Carries criterion IDs of an accepted milestone; reads every stream through the official AG-UI client (protocol conformance); its `src/` import gives the Node coverage of `src/` | many (see report) | still these tests, and the usage tests |
| `acceptance/handler.test.ts` | FR-AG4 to FR-AG10 | kept | Same reasons | many (see report) | still these tests, and the usage tests |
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

No criterion ID moved: every test carrying one (`FR-AG1` to `FR-AG10`, `FR-TC7`, `FR-HT3`, `FR-DU4`, `FR-ASK5`) is kept as is, and `check-criteria` stays green. No regression test of a fixed defect, contract suite, conformance suite or `denyNetwork` was touched.

After: 17 test files, 44 tests (14 acceptance, 2 unit, 28 usage in 10 files).

## Faults

| | Caught | Survived |
|---|---|---|
| Baseline | 39 | 4 |
| Final suite | 43 | 0 |

Every fault caught in the baseline is caught in the final suite (FR-USE4). Each of the 43 faults is also caught by at least one usage test.

Baseline survivors, now caught by a usage test:

- `input-accepts-unknown-resume-status`, `input-accepts-missing-interrupt-id`: the old tests sent these bodies to a handler without a `resume` hook, which answers 400 anyway. `serve-an-agent-to-an-ag-ui-client` sends them to a handler that has one and checks that neither hook is called.
- `discarded-missing-on-after-model-deny`, `discarded-on-any-hook`: the old tests only had an `afterModel` guide. `map-run-events-with-agui-events` maps an `afterModel` deny of a reply with text (discarded) and a `beforeTool` deny after streamed text (not discarded).

## Coverage

`scripts/ci-local.sh test-node` passes with the per-package thresholds (90 % lines, 85 % branches). Usage tests run the built `dist/`, so only the acceptance tests count toward `src/` coverage; after the change `@lugos/ag-ui` is at 97.3 % lines and 92.0 % branches in `src/domain`, 93.3 % lines and 92.5 % branches in `src/runtime`. The `release` path of the handler (lines 147-148) is now exercised only through `dist/`, by `resume-a-run-from-the-clients-answers`.

## Defects found in `src/`

None.
