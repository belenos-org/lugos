# @lugos/mcp: usage registry (M10, D-1)

The usage tests of `@lugos/mcp` live in [`packages/mcp/test/usage/`](../../../typescript/packages/mcp/test/usage/). This registry maps the package's user tasks to its exports, the guide and the tests; it records the decision taken on each test that existed before M10, and the fault reports: the baseline [`mcp.baseline.json`](mcp.baseline.json) (T2, on the suite before any change) and the writer's [`mcp.writer.json`](mcp.writer.json) (T3, on the final suite), both from the catalogue [`scripts/faults/mcp.json`](../../../scripts/faults/mcp.json).

## User tasks

| User task | Exports | Guide / README section | Usage test |
|---|---|---|---|
| Connect to a server, give its tools to an agent, close it | `connectMcp`, `McpOptions`, `McpConnection`, `Fetch` | README "Minimal example"; guide "A complete program" | `connect-to-a-server.test.ts` |
| Decide what a server's tools may do (effects, trust, approval, include) | `connectMcp`, `McpOptions`, `McpToolInfo`, `Fetch` | README "Effects"; guide "A complete program" | `decide-effects-and-approval.test.ts` |
| Keep tool names valid and apart from your own | `connectMcp`, `Fetch` | guide "Failure cases" | `keep-tool-names-apart.test.ts` |
| Read what the model receives from a tool call | `connectMcp`, `Fetch` | README "API surface" (last paragraph); guide "Failure cases" | `read-tool-results.test.ts` |
| Put the run's trace context in each `tools/call` request's `_meta` (added in M14 T9) | `connectMcp`, `McpOptions` (`meta`) | guide "Propagate trace context to the server"; README "Options" | none in `usage/`: `meta` is an option, not an export; [`examples/trace-propagation/trace-propagation.test.ts`](../../../typescript/examples/trace-propagation/trace-propagation.test.ts) holds FR-GOV26 |
| Stop a run while a tool call is in flight | `connectMcp`, `Fetch` | guide "Failure cases" (`aborted`) | `abort-a-tool-call.test.ts` |
| Answer or deny a server's question, across processes | `connectMcp`, `Fetch` | README "Server questions (input-required rounds)" | `answer-a-server-question.test.ts` |
| Follow several questions and rounds; bound them with `maxRounds` | `connectMcp`, `Fetch` | README "Server questions", items "Rounds" and "What lugos does not answer" | `follow-rounds-of-questions.test.ts` |
| Handle a server that is unreachable or speaks another version | `connectMcp` (dynamic import of the entry point) | guide "Failure cases" (`mcp_unavailable`) | `handle-an-unavailable-server.test.ts` |
| Recover a question in a durable run after a crash (`@lugos/hitl` desk) | `connectMcp`, `Fetch` | README "Server questions", items "`requestState` is sensitive" and "After a crash" | `recover-a-question-in-a-durable-run.test.ts` |

Export coverage (`check-usage`): `@lugos/mcp .: 5/5 used, 0 excluded, 0 missing`. [`exclusions.json`](../../../typescript/packages/mcp/test/usage/exclusions.json) is empty: every export is used.

## Criterion IDs

Every criterion ID carried by a removed test is carried by a usage test; `check-criteria` stays green.

| ID | Carried before | Carried now |
|---|---|---|
| FR-MCP1 | `acceptance/connect.test.ts` | `usage/connect-to-a-server.test.ts` |
| FR-MCP2 | `acceptance/effects.test.ts` | `usage/decide-effects-and-approval.test.ts` |
| FR-MCP3 | `acceptance/connect.test.ts` | `usage/keep-tool-names-apart.test.ts` |
| FR-MCP4 | `acceptance/execute.test.ts` | `usage/read-tool-results.test.ts` |
| FR-MCP5 | `acceptance/execute.test.ts` | `usage/abort-a-tool-call.test.ts` |
| FR-MCP6 | `acceptance/rounds.test.ts` | `usage/answer-a-server-question.test.ts` |
| FR-MCP7 | `acceptance/rounds.test.ts` | `usage/follow-rounds-of-questions.test.ts` |
| FR-MCP8 | `acceptance/rounds.test.ts` | `usage/answer-a-server-question.test.ts` |
| FR-MCP9 | `acceptance/unavailable.test.ts` | `usage/handle-an-unavailable-server.test.ts` |
| FR-MCP10 | `acceptance/durable.test.ts` | `usage/recover-a-question-in-a-durable-run.test.ts` |
| FR-CF1 to FR-CF5 | `conformance/*.test.ts` | unchanged (kept) |

`docs/standards.md` listed `acceptance/rounds.test.ts` and `acceptance/effects.test.ts` as evidence for the MCP row; it now lists `usage/answer-a-server-question.test.ts`, `usage/follow-rounds-of-questions.test.ts` and `usage/decide-effects-and-approval.test.ts`.

## Pre-existing tests and their decision

Faults are the catalogue ids the test caught in the baseline. "Caught now by" names the final tests that catch them in `mcp.writer.json`.

| File › test | Decision | Reason | Faults it caught (baseline) | Caught now by |
|---|---|---|---|---|
| `acceptance/connect.test.ts` › FR-MCP1 | rewritten | Same scenario as a usage program, against the built entry point | protocol-version-not-pinned, output-schema-validated, headers-read-once, prefix-not-applied, input-schema-not-verbatim, structured-content-ignored | `connect-to-a-server` FR-MCP1 (all six; protocol-version-not-pinned by every connecting test) |
| `acceptance/connect.test.ts` › FR-MCP3 | rewritten | Same, with the 64-character boundary shown on both sides | protocol-version-not-pinned, dropped-tool-still-checked, prefixed-name-not-checked, include-ignored, name-with-dot-accepted, duplicate-name-accepted | `keep-tool-names-apart` FR-MCP3; include-ignored also by `decide-effects-and-approval` FR-MCP2 |
| `acceptance/effects.test.ts` › FR-MCP2 | rewritten | Same table of annotations, trust predicate, effects, needsApproval, include | protocol-version-not-pinned, unknown-effects-key-accepted, prefix-not-applied, include-ignored, trust-predicate-ignored, needs-approval-true-dropped, annotations-hidden-from-info, untrusted-read-only-hint-honoured, trusted-closed-world-not-write, pinned-effect-loses-to-trust, idempotent-without-trust, idempotent-for-read-only | `decide-effects-and-approval` FR-MCP2 (all) |
| `acceptance/execute.test.ts` › FR-MCP4 | rewritten | Same four results, read from `tool.result` events | protocol-version-not-pinned, is-error-result-not-failed, error-text-dropped, structured-content-ignored, tool-error-wrong-code | `read-tool-results` FR-MCP4 and its isError-text test |
| `acceptance/execute.test.ts` › FR-MCP5 | rewritten | Same abort, with a `fetch` that rejects on abort as the platform's does | protocol-version-not-pinned, abort-signal-not-forwarded | `abort-a-tool-call` FR-MCP5 |
| `acceptance/rounds.test.ts` › FR-MCP6 | rewritten | Same round trip across two connections and a JSON state | protocol-version-not-pinned, default-ids-repeat-across-connections, retry-drops-request-state, question-message-replaced | `answer-a-server-question` FR-MCP6 |
| `acceptance/rounds.test.ts` › FR-MCP7 | rewritten | Same six servers; the wire fixtures are written inline | protocol-version-not-pinned, tool-error-wrong-code, retry-drops-earlier-answers, questions-not-in-key-order, second-question-skipped, bare-request-state-dropped, max-rounds-off-by-one, unanswerable-request-ignored, question-message-replaced | `follow-rounds-of-questions` FR-MCP7 (all) |
| `acceptance/rounds.test.ts` › FR-MCP8 | rewritten | Same refused content | protocol-version-not-pinned, resumed-answer-not-rechecked | `answer-a-server-question` FR-MCP8 |
| `acceptance/unavailable.test.ts` › FR-MCP9 | rewritten | Imports `@lugos/mcp` instead of `src/`; also asserts the entry point's only runtime export | unavailable-error-not-wrapped, protocol-version-not-pinned | `handle-an-unavailable-server` FR-MCP9 |
| `acceptance/durable.test.ts` › FR-MCP10 | rewritten | Same three processes with `@lugos/hitl`'s desk; the dying save port is inline | protocol-version-not-pinned | `recover-a-question-in-a-durable-run` FR-MCP10 |
| `unit/connect.test.ts` › refuses a maxRounds that is not a positive integer and a URL that does not parse | merged | Into `connect-to-a-server` (options lugos cannot use) | max-rounds-zero-accepted | `connect-to-a-server` › given options lugos cannot use |
| `unit/connect.test.ts` › accepts a URL object | merged | Into `connect-to-a-server` (IdGen and a URL object) | protocol-version-not-pinned | `connect-to-a-server` › given an IdGen and a URL object |
| `unit/connect.test.ts` › answers arguments that are not an object with input_invalid, sending nothing | rewritten | Through a run: the model's tool calls with `[1]`, `"text"`, `null` | non-object-arguments-wrong-code, protocol-version-not-pinned | `read-tool-results` › arguments that are not a JSON object |
| `unit/connect.test.ts` › accepts 10 input-required rounds by default, and ends the call tool_failed at the 11th | rewritten | Through a run, with no `maxRounds` | max-rounds-off-by-one, tool-error-wrong-code, protocol-version-not-pinned | `follow-rounds-of-questions` › no maxRounds |
| `unit/connect.test.ts` › tags each connection's request ids with an id from the caller's ids | merged | Into `connect-to-a-server` with `sequentialIds` | protocol-version-not-pinned | `connect-to-a-server` › given an IdGen and a URL object |
| `unit/connect.test.ts` › declares only the form elicitation capability, on every request | merged | Into `answer-a-server-question` FR-MCP6, on every request sent | protocol-version-not-pinned | `answer-a-server-question` FR-MCP6 |
| `unit/connect.test.ts` › turns the server's form question into a returned ask that carries its requestState | merged | Shown through the run: the interrupt's elicitation, and the requestState sent back (FR-MCP6); the carry's shape is internal | question-message-replaced, protocol-version-not-pinned | `answer-a-server-question` FR-MCP6, `follow-rounds-of-questions` FR-MCP7 |
| `unit/entry-point.test.ts` › exports connectMcp | merged | Into `handle-an-unavailable-server` FR-MCP9, which imports the entry point | none | `handle-an-unavailable-server` FR-MCP9 |
| `unit/distinct-ids.test.ts` › both tests | kept | Sole guard of the tagging of `notifications/cancelled` (fault `c-cancellation-not-tagged` of the challenge) and of the edge cases of response ids (foreign ids, `T:null`, server-initiated ids). The 2026-07-28 HTTP transport cancels a tool call by aborting its request: no `notifications/cancelled` goes through the caller's `fetch` (checked in T4), so no usage test can observe it | none | c-cancellation-not-tagged (challenge) |
| `unit/rounds.test.ts` › ends with tool_failed for a carry lugos did not write | kept | Sole guard: no public seam produces a foreign carry, short of editing a stored run state by hand | tool-error-wrong-code | itself, and the usage tests above |
| `unit/rounds.test.ts` › ends with input_invalid when an approved answer has no content | kept | Sole guard: `@lugos/core` refuses a resume that approves an elicitation without content (`LugosConfigError` "no answer … fits it"), so only the pure function shows it | none | — |
| `unit/rounds.test.ts` › starts with a plain tools/call when the call carries nothing | deleted | Every usage test that calls a tool shows the first tools/call without `requestState` or `inputResponses` (FR-MCP6 asserts it) | none | — |
| `unit/rounds.test.ts` › keeps the requestState and the round for the retry, with every answer | deleted | The retry's body is asserted on the wire | retry-drops-request-state | `answer-a-server-question` FR-MCP6 and the expired-state test; FR-CF3 |
| `unit/rounds.test.ts` › ends with tool_failed for a server request that is not a form elicitation | deleted | Shown on the wire (URL mode, sampling, nested form) | tool-error-wrong-code, unanswerable-request-ignored | `follow-rounds-of-questions` FR-MCP7 |
| `unit/rounds.test.ts` › asks the first question in key order, keeping the others pending | deleted | Shown on the wire (two questions out of key order) | questions-not-in-key-order, question-message-replaced | `follow-rounds-of-questions` FR-MCP7 |
| `unit/tools.test.ts` › keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool | kept | Sole guard: JSON text cannot carry a non-JSON schema, so no public seam shows the refusal | input-schema-not-verbatim | itself, `connect-to-a-server` FR-MCP1, FR-CF5 |
| `unit/tools.test.ts` › gives the structured content, else the content, else an empty array | deleted | Shown through runs (structuredContent, content) | structured-content-ignored | `connect-to-a-server` FR-MCP1, `read-tool-results` FR-MCP4 |
| `unit/tools.test.ts` › turns an error result into tool_failed with its text parts, or a fixed message without any | rewritten | Through a run with an SDK server: text parts on separate lines, and the fixed message for an image only | is-error-result-not-failed, error-text-dropped, structured-content-ignored, tool-error-wrong-code | `read-tool-results` › isError results with several text parts |
| `unit/tools.test.ts` › refuses names outside the pattern and duplicates | deleted | Shown through `connectMcp` (a.b, longer than 64, exactly 64, listed twice) | duplicate-name-accepted | `keep-tool-names-apart` FR-MCP3 |
| `unit/tools.test.ts` › maps a pinned effect whatever the trust, and idempotent only when trusted | deleted | The whole table is shown through `connectMcp` | idempotent-for-read-only | `decide-effects-and-approval` FR-MCP2 |
| `conformance/*.test.ts` (5 files, FR-CF1 to FR-CF5) and their helpers | kept | Standards conformance suites (G-2), ported from the official MCP suite; their helpers `in-process-server.ts`, `rounds.ts`, `runs.ts` and `scenarios.ts` stay with them | protocol-version-not-pinned, input-schema-not-verbatim, tool-error-wrong-code, retry-drops-request-state | themselves |

## Counts

| | Files | Tests |
|---|---|---|
| Before (non-usage tests at `a035bb7`) | 16 | 36 (acceptance 10, conformance 5, unit 21) |
| After T3 | 17 | 36: usage 9 files, 18 tests; conformance 5 files, 5 tests; unit 3 files, 13 tests |
| After T4 | 17 | 30: usage 9 files, 20 tests; conformance 5 files, 5 tests; unit 3 files, 5 tests (`distinct-ids` 2, `rounds` 2, `tools` 1) |
| After T5 (final) | 17 | 27: usage 9 files, 18 tests; conformance 5 files, 5 tests; unit 3 files, 4 tests |

## T5 minimality (FR-USE5)

The minimality report flagged 8 mcp tests with no fault caught alone, no export covered alone and no automatic reason. Decisions (final report `mcp.final.json`: 55 of 55 caught, the 50 earlier faults included; no `**none**` row left for mcp):

| Flagged test | Decision |
|---|---|
| `usage/follow-rounds-of-questions` › no maxRounds (10 rounds, the 11th fails) | Fault added: `min-default-max-rounds-not-ten` (README, `maxRounds` default `10`); this test alone catches it |
| `usage/read-tool-results` › isError results with several text parts and with an image only | Fault added: `min-error-text-first-part-only` (README: an `isError` result gives `tool_failed` with the server's text); this test alone catches it |
| `usage/answer-a-server-question` › denied with a reason | Merged into FR-MCP8: the same interrupted state is also resumed denied; the model receives `{ code: 'denied', message }`, and the server still ran once. Denial is core behaviour, so no mcp fault can single it out |
| `usage/answer-a-server-question` › expired requestState | Merged into FR-MCP6: the saved state is resumed a third time through a server that refuses the retry; the model receives `tool_failed` with the server's text (the same assertions) |
| `unit/distinct-ids` › passes everything else through | Merged into the other `distinctIds` test, which alone catches `c-cancellation-not-tagged` |
| `unit/rounds` › a carry lugos did not write | Fault added: `min-foreign-request-state-sent` (README: the retry sends exactly the requestState the server sent, never one it did not send); this test alone catches it |
| `unit/rounds` › an approved answer without content | Fault added: `min-answer-without-content-sent` (README: the answer is checked against the form again; one that fails ends the call `input_invalid` and sends nothing); this test alone catches it, since core refuses such a resume first |
| `unit/tools` › an inputSchema that is not JSON | Fault added: `min-non-json-schema-replaced` (README: each tool has the server's inputSchema verbatim); this test alone catches it |

Tests: 30 → 27 (usage 20 → 18, unit 5 → 4, conformance 5).

## Node coverage of `packages/mcp/src`

In T3 the usage tests ran against `dist/`, which the Node coverage of `src/` did not count, so the pure unit tests were kept whole for the 90 % / 85 % threshold. Since main commit `44883bc`, Vitest resolves `@lugos/*` to `src/`, and the usage tests count. In T4 the unit tests kept only for coverage are removed; what remains is the sole guard of something no public seam shows. Measured on Node 22 (`vitest run … --coverage.include="packages/mcp/src/**/*.ts"`):

| Tests | Lines | Branches |
|---|---|---|
| `packages/mcp/test/usage` alone | 96.68 % | 82.6 % |
| All mcp tests (usage, conformance, unit) | 100 % | 97.51 % |

`test-node` passes with the package's threshold unchanged.

## Faults

| Report | Caught | Survived |
|---|---|---|
| Baseline (`mcp.baseline.json`) | 37 / 38 | protocol-error-text-dropped |
| Final (`mcp.writer.json`, after T4) | 38 / 38 | none |
| Challenger's 12 faults, on the final suite (`mcp.challenger-faults.writer.json`) | 12 / 12 | none (7 survived on the T3 suite) |

FR-USE4: every fault caught in the baseline is caught in the final report. The baseline survivor, `protocol-error-text-dropped` (a protocol or transport error during a tool call gives `tool_failed` with the server's text), is now caught by two natural usage tests: `answer-a-server-question` › a server that refuses the retry because its requestState expired (the model reads "requestState expired, ask again"), and `read-tool-results` FR-MCP4 (a server handler that throws: the model reads "the handler broke").

Of the challenger's faults, all are caught by usage tests except `c-cancellation-not-tagged`, which only `unit/distinct-ids.test.ts` catches (see above). No catalogue entry looks wrong; no `src/` defect was found.

## Exclusions

None: `exclusions.json` is `{}`.

## T6 cold reader

T6 cold reader (`lugos-aj9.6`, FR-USE7): read-tool-results's input_invalid test now registers its server tool with an input schema (`fromJsonSchema` of the server SDK) whose handler reads the model's input from its arguments, and asserts the schema the model sees. Report: [mcp.final.json](mcp.final.json), 55 of 55 caught, none lost.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F3.** `rounds.ts:98`, the fallback for a server request that is not an object: the SDK checks only that `inputRequests` is an object, so such a value reaches lugos, but the tool call ends with `tool_failed` either way (without the fallback, destructuring `null` throws, and `connect.ts` turns any throw into `tool_failed`); only the message wording differs, which the README does not state. `tools.ts:100`, `result.content ?? []`: the SDK's `CallToolResultSchema` gives `content` the default `[]`, so a result never reaches lugos without it. Both are defensive defaults with no public witness; no fault added. **F8:** six titles over 400 characters are now at most 300, their criterion IDs kept. `src/` unchanged. Report: [mcp.final.json](mcp.final.json), 55 of 55 caught, none lost.
