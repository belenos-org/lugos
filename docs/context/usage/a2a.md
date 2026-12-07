# Usage registry: `@lugos/a2a` (M10, D-1)

The usage tests of `@lugos/a2a` live in [`packages/a2a/test/usage/`](../../../typescript/packages/a2a/test/usage/). Each file is one user task, a complete program that imports lugos only through `@lugos/*` and talks to a remote agent written by hand as a `Request => Response` function, so it runs offline. The fault catalogue is [`scripts/faults/a2a.json`](../../../scripts/faults/a2a.json); its baseline report is [`a2a.baseline.json`](a2a.baseline.json) and the report on the final suite is [`a2a.writer.json`](a2a.writer.json).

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

Export coverage (`check-usage`): 5 of 5 exports used, 0 excluded, 0 missing. [`exclusions.json`](../../../typescript/packages/a2a/test/usage/exclusions.json) is empty.

## Existing tests

Before M10 the package had 18 tests in 10 test files (plus 6 support and fixture modules). Every acceptance and conformance test imports `src/` and the shared support modules (the SDK's own server behind an in-process adapter, a recording `fetch`, the TCK behaviours), so none is a usage test.

| File | Test | Decision | Reason | Faults it caught in the baseline | Where they are caught now |
|---|---|---|---|---|---|
| `acceptance/connect.test.ts` | FR-A2A1 | **rewritten as usage** (T4, C1) | The SDK server only served the card JSON here, so a hand-written agent gives the same evidence. The ID moved to the first test of `connect-to-a-remote-agent`, which now asserts the whole *then* clause: `inputSchema` deep-equal (with `additionalProperties: false`), no `idempotent`, no `validate`, the card request's headers and `A2A-Version`, the callback read once, and the second agent, named `weather_agent`, under a path | card-path-trailing-slash-missing, effect-default-read, name-option-unchecked, skill-description-dropped, tool-name-dot-accepted | Here, and in `connect-to-a-remote-agent` |
| `acceptance/connect.test.ts` | FR-A2A2 | kept | Carries FR-A2A2, and holds the only cases for malformed cards (a JSON array, no `name`, no `supportedInterfaces`); its Given names the in-process server, an accepted milestone's criterion | a2a-unavailable-wrong-code, card-fetch-error-wrong-class, headers-read-once-at-connection, interface-binding-unchecked, interface-version-unchecked, max-rounds-zero-accepted, origin-scheme-and-port-ignored, origins-option-ignored, redirect-followed, relative-interface-url-accepted, reserved-header-case-sensitive | Here, and in `connect-to-a-remote-agent`, `keep-messages-on-the-agents-origin`, `send-credentials-with-each-request` |
| `acceptance/execute.test.ts` | FR-A2A3 | kept | Carries FR-A2A3; its Given names the SDK executor's `tck-*` behaviours and the server's recorded ids, so it cannot move without amending an accepted milestone's criteria (an M10 non-goal) | completed-task-later-artifacts-dropped, data-part-not-unwrapped, message-id-round-shifted, task-context-id-dropped | Here, and in `delegate-a-task-to-a-remote-agent` |
| `acceptance/execute.test.ts` | FR-A2A4 | kept | Carries FR-A2A4; its Given names the SDK executor's `tck-*` behaviours and the server's recorded ids, so it cannot move without amending an accepted milestone's criteria (an M10 non-goal) | auth-required-asked, data-part-not-unwrapped, failure-state-not-named, input-invalid-wrong-code, working-task-taken-as-completed | Here, and in `handle-a-failed-remote-task`, `delegate-a-task-to-a-remote-agent` |
| `acceptance/execute.test.ts` | FR-A2A5 | kept (coordinator ruling on T4 C3) | Carries FR-A2A5, whose Given names the SDK executor's `tck-wait`; the criteria of an accepted milestone are not amended. The resumed-round abort is also in `stop-a-delegated-task` now | aborted-signal-sends, carry-round-not-advanced, resume-task-ids-dropped, signal-not-forwarded | Here, and in `stop-a-delegated-task`, `answer-a-remote-agent-question` |
| `acceptance/execute.test.ts` | rejects with exactly the signal's reason … (M7 judge, F2) | **rewritten as usage** (T4, C2) | Regression test of a fixed defect: G-2 allows rewriting it. The third test of `stop-a-delegated-task` is the same case, marked `Regression: M7 judge, F2`; the SDK server played no part, since the abort comes before any reply | abort-becomes-tool-failed | Here, and in `stop-a-delegated-task` |
| `acceptance/rounds.test.ts` | FR-A2A6 | kept | Carries FR-A2A6; its Given names the SDK executor's `tck-*` behaviours and the server's recorded ids, so it cannot move without amending an accepted milestone's criteria (an M10 non-goal) | ask-default-message-unnamed, carry-round-not-advanced | Here, and in `answer-a-remote-agent-question` |
| `acceptance/rounds.test.ts` | FR-A2A7 | kept | Carries FR-A2A7; its Given names the SDK executor's `tck-*` behaviours and the server's recorded ids, so it cannot move without amending an accepted milestone's criteria (an M10 non-goal) | carry-round-not-advanced, message-id-round-shifted, resume-sends-model-message, resume-task-ids-dropped, task-context-id-dropped | Here, and in `answer-a-remote-agent-question` |
| `acceptance/rounds.test.ts` | FR-A2A8 | kept | Carries FR-A2A8; its Given names the SDK executor's `tck-*` behaviours and the server's recorded ids, so it cannot move without amending an accepted milestone's criteria (an M10 non-goal) and ports ACTS CORE-MULTI-001 | answer-extra-keys-accepted, carry-round-not-advanced, max-rounds-off-by-one, message-id-round-shifted, resume-sends-model-message, resume-task-ids-dropped | Here, and in `answer-a-remote-agent-question` |
| `acceptance/durable.test.ts` | FR-A2A9 | kept | Carries FR-A2A9; the only test of a durable run through `@lugos/hitl`'s desk | carry-round-not-advanced, resume-sends-model-message, resume-task-ids-dropped, task-context-id-dropped | Here, and in `answer-a-remote-agent-question` |
| `acceptance/durable.test.ts` | FR-A2A10 | kept | Carries FR-A2A10; the only test of the recovery after a crash (messageId stable across recovery) | carry-round-not-advanced, effect-default-read, message-id-round-shifted, resume-task-ids-dropped | Here, and in `answer-a-remote-agent-question`, `delegate-a-task-to-a-remote-agent`, `connect-to-a-remote-agent` |
| `acceptance/import.test.ts` | FR-A2A11 | kept | Carries FR-A2A11; the only test that the import has no side effect (globals, timers, `fetch`) | effect-default-read, needs-approval-dropped | Here, and in `approve-before-a-message-is-sent`, `connect-to-a-remote-agent` |
| `conformance/fixture.test.ts` | FR-ACF1 | kept | Standards conformance suite (G-2); carries FR-ACF1 | none (it reads the vendored fixture, not `src/`) | — |
| `conformance/client-parse.test.ts` | FR-ACF2 | kept | Standards conformance suite (G-2), ACTS CLIENT-PARSE-001 to -006 | completed-task-later-artifacts-dropped, data-part-not-unwrapped, raw-file-bytes-leaked, task-context-id-dropped | Here, and in `delegate-a-task-to-a-remote-agent` |
| `conformance/versions.test.ts` | FR-ACF3 | kept | Standards conformance suite (G-2), TCK VER-CLIENT-001/002, CARD-CLIENT-001, ACTS CLIENT-CAP-001 | carry-round-not-advanced, interface-binding-unchecked, interface-patch-version-refused, interface-version-unchecked, tenant-not-sent | Here, and in `connect-to-a-remote-agent`, `delegate-a-task-to-a-remote-agent` |
| `unit/imports.test.ts` | imports only @a2a-js/sdk/client, … and no node:* module | kept | Internal test of NFR-4 of M7: the source's imports are an invariant no public seam shows | none (no catalogue fault touches an import) | — |
| `unit/imports.test.ts` | reads every import form, so a node:* import or a server entry would be caught | kept | Guards the first test's parser against a false pass | none | — |
| `unit/entry-point.test.ts` | exports connectA2a and nothing else at run time | **deleted** | The committed `api/a2a.d.ts` snapshot (`check-api`) already pins the entry point to one value export, `connectA2a`, and `src/index.ts` is the only barrel; every usage test imports through that entry point. It carried no criterion ID and caught no fault | none | — |

Why the other acceptance tests stay rather than being rewritten as usage tests: each carries a criterion ID that `check-criteria` reads by name (a duplicated ID fails it), and the Givens of FR-A2A2 to FR-A2A10 name the in-process server or the SDK executor's `tck-*` behaviours, so moving them would amend an accepted milestone's criteria, which M10 excludes. The interoperability evidence against the SDK's own server is FR-ACF3's, a conformance suite kept under G-2. FR-A2A1 (the server only served a card) and the F2 regression (no reply involved) did not depend on the server and moved to usage tests in T4. Since main's 44883bc the usage tests count toward Node coverage of `src/`; no kept test is a coverage carrier only.

### Test counts

| | Files | Tests |
|---|---|---|
| Before | 10 test files | 18 |
| After T3 | 9 existing + 8 usage = 17 test files | 17 existing + 25 usage = 42 |
| After T4 | 9 existing + 8 usage = 17 test files | 15 existing + 26 usage = 41 |
| After T5 | 9 existing + 8 usage = 17 test files | 15 existing + 13 usage = 28 |

## Fault report

| | Caught | Survived |
|---|---|---|
| Baseline (`a2a.baseline.json`) | 37 | 3 |
| Final (`a2a.writer.json`) | 40 | 0 |

FR-USE4: every fault caught in the baseline is caught in the final report, and every one of the 40 faults is caught by at least one usage test. Since T4 (C7) `stop-a-delegated-task` bounds each wait to one second, so under `signal-not-forwarded` it fails by name instead of hanging the suite.

### Baseline survivors, now caught

| Fault | Why the baseline missed it | Caught now by |
|---|---|---|
| text-parts-joined-without-newline | No test served a reply with two text parts | `delegate-a-task-to-a-remote-agent`: an artifact with `Sunny.` and `Light wind.` |
| completed-status-message-ignored | No test completed a task without artifacts but with a status message | `delegate-a-task-to-a-remote-agent`: a completed task whose value is its status message |
| carry-fractional-round-accepted | FR-A2A8 tampers the carry's round to `0.5`, which `round < 1` refuses anyway: the integer check is never the deciding one | `answer-a-remote-agent-question`: a stored state whose round is `1.5` gives `tool_failed` and sends nothing |

No survivor remains, so none is classed as equivalent or unobservable. No catalogue entry looks wrong.

## Defects found in `src/`

None.

## T5 minimality (FR-USE5, lugos-aj9.5)

The minimality report flagged 20 a2a tests with no catalogue fault alone, no export alone and no recorded reason: 18 usage tests, because the kept acceptance tests catch the same faults, and the 2 tests of `unit/imports.test.ts`. Five faults were appended to `scripts/faults/a2a.json`, each citing a README or guide sentence that only one usage test showed; the other flagged tests were merged into the test of their file that now catches a fault alone. No assertion was dropped.

| File | Flagged tests | Decision |
|---|---|---|
| `unit/imports.test.ts` | both | Kept, titles now say they carry NFR-4 of M7 (the bullet asks for exactly this unit test); NFR-4 is not a criteria-table row, so `check-criteria` is unaffected |
| `answer-a-remote-agent-question` | 3 (store and resume, two asks, `maxRounds: 1`) | Merged into one test; it alone catches `min-max-rounds-reason-dropped` (the model is told the bound it passed). The deny/invalid/altered test is unchanged |
| `approve-before-a-message-is-sent` | 2 (`needsApproval: true`, `effect: read`) | Merged into one test that passes your own `needsApproval` predicate (questions go out, bookings wait) and shows `effect: read` on the approval request; it alone catches `min-needs-approval-predicate-dropped` |
| `delegate-a-task-to-a-remote-agent` | 1 (direct message) | Merged into the "completed task without artifacts" test, which alone catches `completed-status-message-ignored` |
| `handle-a-failed-remote-task` | 4 | Merged into one test, now also with a task still `SUBMITTED`; it alone catches `min-submitted-task-taken-as-completed` |
| `keep-messages-on-the-agents-origin` | 3 | Merged into one test, now also with a subdomain endpoint; it alone catches `min-subdomain-taken-as-same-origin` |
| `send-credentials-with-each-request` | 3 | Merged into one test; the rotating token alone catches `min-headers-cached-after-first-message` |
| `stop-a-delegated-task` | 2 (run abort, resumed-round abort) | Merged with the F2 regression test into one test whose title names `Regression: M7 judge, F2`; the regression case is unchanged inside it |

Faults: 57 of 57 caught (`a2a.final.json`); the 52 caught on main are all still caught, and each `min-` fault is caught by its usage test alone. `bun scripts/minimality.ts docs/context/usage/a2a.final.json` lists no `**none**` row for a2a. Tests: 41 → 28 (usage 26 → 13, others 15 → 15).

## T6 cold reader

T6 cold reader (`lugos-aj9.6`, FR-USE7): delegate-a-task-to-a-remote-agent's first test now asserts the tool as the model sees it in its request (name, description and input schema). Report: [a2a.final.json](a2a.final.json), 57 of 57 caught, none lost.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F8:** one title over 400 characters (FR-A2A1, 1,138) is now at most 300, its criterion ID kept. `src/` unchanged. Report: [a2a.final.json](a2a.final.json), 57 of 57 caught, none lost.
