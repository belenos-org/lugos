# Usage registry: `@lugos/a2a` (M10, D-1)

The usage tests of `@lugos/a2a` live in [`packages/a2a/test/usage/`](../../../packages/a2a/test/usage/). Each file is one user task, a complete program that imports lugos only through `@lugos/*` and talks to a remote agent written by hand as a `Request => Response` function, so it runs offline. The fault catalogue is [`scripts/faults/a2a.json`](../../../scripts/faults/a2a.json); its baseline report is [`a2a.baseline.json`](a2a.baseline.json) and the report on the final suite is [`a2a.writer.json`](a2a.writer.json).

## User tasks

| User task | Usage test | Exports used | Guide section ([a2a.md](../../guides/a2a.md)) |
|---|---|---|---|
| Connect to a remote agent and get one tool for it | `connect-to-a-remote-agent.test.ts` | `connectA2a`, `A2aOptions`, `A2aConnection`, `A2aCardInfo`, `Fetch` | The steps (2, 3); Failure cases |
| Let the model delegate a task and read the reply | `delegate-a-task-to-a-remote-agent.test.ts` | `connectA2a` | A complete program; The steps (6) |
| Let the model see why a remote task failed, and go on | `handle-a-failed-remote-task.test.ts` | `connectA2a` | Failure cases |
| Let a person answer the remote agent's question, maybe in another process | `answer-a-remote-agent-question.test.ts` | `connectA2a` | The steps (5, 6) |
| Make sure messages and credentials go only where allowed | `keep-messages-on-the-agents-origin.test.ts` | `connectA2a`, `Fetch` | The steps (2) |
| Send credentials, and rotate them without reconnecting | `send-credentials-with-each-request.test.ts` | `connectA2a`, `Fetch` | The steps (2) |
| Have a person approve each message before it leaves | `approve-before-a-message-is-sent.test.ts` | `connectA2a`, `Fetch` | A complete program; The steps (3, 4) |
| Stop waiting for a remote agent | `stop-a-delegated-task.test.ts` | `connectA2a`, `Fetch` | Failure cases (`aborted`) |

Export coverage (`check-usage`): 5 of 5 exports used, 0 excluded, 0 missing. [`exclusions.json`](../../../packages/a2a/test/usage/exclusions.json) is empty.

## Existing tests

Before M10 the package had 18 tests in 10 test files (plus 6 support and fixture modules). Every acceptance and conformance test imports `src/` and the shared support modules (the SDK's own server behind an in-process adapter, a recording `fetch`, the TCK behaviours), so none is a usage test.

| File | Test | Decision | Reason | Faults it caught in the baseline | Where they are caught now |
|---|---|---|---|---|---|
| `acceptance/connect.test.ts` | FR-A2A1 | kept | Carries FR-A2A1; runs against the SDK's own server, interoperability evidence a hand-written agent does not give | card-path-trailing-slash-missing, effect-default-read, name-option-unchecked, skill-description-dropped, tool-name-dot-accepted | Here, and in `connect-to-a-remote-agent` |
| `acceptance/connect.test.ts` | FR-A2A2 | kept | Carries FR-A2A2 | a2a-unavailable-wrong-code, card-fetch-error-wrong-class, headers-read-once-at-connection, interface-binding-unchecked, interface-version-unchecked, max-rounds-zero-accepted, origin-scheme-and-port-ignored, origins-option-ignored, redirect-followed, relative-interface-url-accepted, reserved-header-case-sensitive | Here, and in `connect-to-a-remote-agent`, `keep-messages-on-the-agents-origin`, `send-credentials-with-each-request` |
| `acceptance/execute.test.ts` | FR-A2A3 | kept | Carries FR-A2A3 | completed-task-later-artifacts-dropped, data-part-not-unwrapped, message-id-round-shifted, task-context-id-dropped | Here, and in `delegate-a-task-to-a-remote-agent` |
| `acceptance/execute.test.ts` | FR-A2A4 | kept | Carries FR-A2A4 | auth-required-asked, data-part-not-unwrapped, failure-state-not-named, input-invalid-wrong-code, working-task-taken-as-completed | Here, and in `handle-a-failed-remote-task`, `delegate-a-task-to-a-remote-agent` |
| `acceptance/execute.test.ts` | FR-A2A5 | kept | Carries FR-A2A5 | aborted-signal-sends, carry-round-not-advanced, resume-task-ids-dropped, signal-not-forwarded | Here, and in `stop-a-delegated-task`, `answer-a-remote-agent-question` |
| `acceptance/execute.test.ts` | rejects with exactly the signal's reason … (M7 judge, F2) | kept | Regression test of a fixed defect (G-2) | abort-becomes-tool-failed | Here, and in `stop-a-delegated-task` |
| `acceptance/rounds.test.ts` | FR-A2A6 | kept | Carries FR-A2A6 | ask-default-message-unnamed, carry-round-not-advanced | Here, and in `answer-a-remote-agent-question` |
| `acceptance/rounds.test.ts` | FR-A2A7 | kept | Carries FR-A2A7 | carry-round-not-advanced, message-id-round-shifted, resume-sends-model-message, resume-task-ids-dropped, task-context-id-dropped | Here, and in `answer-a-remote-agent-question` |
| `acceptance/rounds.test.ts` | FR-A2A8 | kept | Carries FR-A2A8 and ports ACTS CORE-MULTI-001 | answer-extra-keys-accepted, carry-round-not-advanced, max-rounds-off-by-one, message-id-round-shifted, resume-sends-model-message, resume-task-ids-dropped | Here, and in `answer-a-remote-agent-question` |
| `acceptance/durable.test.ts` | FR-A2A9 | kept | Carries FR-A2A9; the only test of a durable run through `@lugos/hitl`'s desk | carry-round-not-advanced, resume-sends-model-message, resume-task-ids-dropped, task-context-id-dropped | Here, and in `answer-a-remote-agent-question` |
| `acceptance/durable.test.ts` | FR-A2A10 | kept | Carries FR-A2A10; the only test of the recovery after a crash (messageId stable across recovery) | carry-round-not-advanced, effect-default-read, message-id-round-shifted, resume-task-ids-dropped | Here, and in `answer-a-remote-agent-question`, `delegate-a-task-to-a-remote-agent`, `connect-to-a-remote-agent` |
| `acceptance/import.test.ts` | FR-A2A11 | kept | Carries FR-A2A11; the only test that the import has no side effect (globals, timers, `fetch`) | effect-default-read, needs-approval-dropped | Here, and in `approve-before-a-message-is-sent`, `connect-to-a-remote-agent` |
| `conformance/fixture.test.ts` | FR-ACF1 | kept | Standards conformance suite (G-2); carries FR-ACF1 | none (it reads the vendored fixture, not `src/`) | — |
| `conformance/client-parse.test.ts` | FR-ACF2 | kept | Standards conformance suite (G-2), ACTS CLIENT-PARSE-001 to -006 | completed-task-later-artifacts-dropped, data-part-not-unwrapped, raw-file-bytes-leaked, task-context-id-dropped | Here, and in `delegate-a-task-to-a-remote-agent` |
| `conformance/versions.test.ts` | FR-ACF3 | kept | Standards conformance suite (G-2), TCK VER-CLIENT-001/002, CARD-CLIENT-001, ACTS CLIENT-CAP-001 | carry-round-not-advanced, interface-binding-unchecked, interface-patch-version-refused, interface-version-unchecked, tenant-not-sent | Here, and in `connect-to-a-remote-agent`, `delegate-a-task-to-a-remote-agent` |
| `unit/imports.test.ts` | imports only @a2a-js/sdk/client, … and no node:* module | kept | Internal test of NFR-4 of M7: the source's imports are an invariant no public seam shows | none (no catalogue fault touches an import) | — |
| `unit/imports.test.ts` | reads every import form, so a node:* import or a server entry would be caught | kept | Guards the first test's parser against a false pass | none | — |
| `unit/entry-point.test.ts` | exports connectA2a and nothing else at run time | **deleted** | The committed `api/a2a.d.ts` snapshot (`check-api`) already pins the entry point to one value export, `connectA2a`, and `src/index.ts` is the only barrel; every usage test imports through that entry point. It carried no criterion ID and caught no fault | none | — |

Why the acceptance tests stay rather than being rewritten as usage tests: each carries a criterion ID that `check-criteria` reads by name (a duplicated ID fails it, so an ID can move only by deleting its carrier), and they run against the A2A SDK's own server (`DefaultRequestHandler`, `JsonRpcTransportHandler`), which is the interoperability evidence of M7 (ADR 0011, section 11). A usage test written for a reader cannot inline that server and its 100-line adapter without stopping being a page of documentation. The usage tests cover the same guarantees from the application's side, against hand-written agents, and catch every catalogue fault on their own (see below).

### Test counts

| | Files | Tests |
|---|---|---|
| Before | 10 test files | 18 |
| After | 9 existing + 7 usage = 16 test files | 17 existing + 25 usage = 42 |

## Fault report

| | Caught | Survived |
|---|---|---|
| Baseline (`a2a.baseline.json`) | 37 | 3 |
| Final (`a2a.writer.json`) | 40 | 0 |

FR-USE4: every fault caught in the baseline is caught in the final report. Every one of the 40 faults is also caught by at least one usage test, except that `signal-not-forwarded` makes the suite hang: the runner reports `(timeout)` and names only FR-A2A5. The usage test `stop-a-delegated-task` is built to fail under it too (its first case asserts that the `SendMessage` request's signal is aborted; its second waits for `execute` to reject, which it never does), but the runner's timeout leaves its name out of the report.

### Baseline survivors, now caught

| Fault | Why the baseline missed it | Caught now by |
|---|---|---|
| text-parts-joined-without-newline | No test served a reply with two text parts | `delegate-a-task-to-a-remote-agent`: an artifact with `Sunny.` and `Light wind.` |
| completed-status-message-ignored | No test completed a task without artifacts but with a status message | `delegate-a-task-to-a-remote-agent`: a completed task whose value is its status message |
| carry-fractional-round-accepted | FR-A2A8 tampers the carry's round to `0.5`, which `round < 1` refuses anyway: the integer check is never the deciding one | `answer-a-remote-agent-question`: a stored state whose round is `1.5` gives `tool_failed` and sends nothing |

No survivor remains, so none is classed as equivalent or unobservable. No catalogue entry looks wrong.

## Defects found in `src/`

None.
