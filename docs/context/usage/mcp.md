# @lugos/mcp: usage registry (M10, D-1)

The usage tests of `@lugos/mcp` live in [`packages/mcp/test/usage/`](../../../packages/mcp/test/usage/). This registry maps the package's user tasks to its exports, the guide and the tests; it records the decision taken on each test that existed before M10, and the fault reports: the baseline [`mcp.baseline.json`](mcp.baseline.json) (T2, on the suite before any change) and the writer's [`mcp.writer.json`](mcp.writer.json) (T3, on the final suite), both from the catalogue [`scripts/faults/mcp.json`](../../../scripts/faults/mcp.json).

## User tasks

| User task | Exports | Guide / README section | Usage test |
|---|---|---|---|
| Connect to a server and give its tools to an agent | `connectMcp`, `McpOptions`, `McpConnection`, `Fetch` | README "Minimal example"; guide "A complete program" | `connect-to-a-server.test.ts` |
| Decide what a server's tools may do (effects, trust, approval, include) | `connectMcp`, `McpOptions`, `McpToolInfo`, `Fetch` | README "Effects"; guide "A complete program" | `decide-effects-and-approval.test.ts` |
| Keep tool names valid and apart from your own | `connectMcp`, `Fetch` | guide "Failure cases" | `keep-tool-names-apart.test.ts` |
| Read what the model receives from a tool call | `connectMcp`, `Fetch` | README "API surface" (last paragraph); guide "Failure cases" | `read-tool-results.test.ts` |
| Stop a run while a tool call is in flight | `connectMcp`, `Fetch` | guide "Failure cases" (`aborted`) | `abort-a-tool-call.test.ts` |
| Answer a server's question, across processes | `connectMcp`, `Fetch` | README "Server questions (input-required rounds)" | `answer-a-server-question.test.ts` |
| Follow several questions and rounds; bound them with `maxRounds` | `connectMcp`, `Fetch` | README "Server questions", items "Rounds" and "What lugos does not answer" | `follow-rounds-of-questions.test.ts` |
| Handle a server that is unreachable or speaks another version | `connectMcp` (dynamic import of the entry point) | guide "Failure cases" (`mcp_unavailable`) | `handle-an-unavailable-server.test.ts` |
| Recover a question in a durable run after a crash (`@lugos/hitl` desk) | `connectMcp`, `Fetch` | README "Server questions", items "`requestState` is sensitive" and "After a crash" | `recover-a-question-in-a-durable-run.test.ts` |

Export coverage (`check-usage`): `@lugos/mcp .: 5/5 used, 0 excluded, 0 missing`. [`exclusions.json`](../../../packages/mcp/test/usage/exclusions.json) is empty: every export is used.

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
| `unit/distinct-ids.test.ts` › both tests | kept | Internal invariant no public seam shows: the transport wrapper tags cancellations, restores response ids and leaves server-initiated ids and foreign ids alone; the usage tests only see ids that leave the client | none | — |
| `unit/rounds.test.ts` › ends with tool_failed for a carry lugos did not write | kept | Internal: no public seam produces a foreign carry, short of editing a stored run state by hand. Also holds the Node coverage threshold of `packages/mcp/src` (see below). | tool-error-wrong-code | itself, and the usage tests above |
| `unit/rounds.test.ts` › ends with input_invalid when an approved answer has no content | kept | Internal: `@lugos/core` refuses a resume that approves an elicitation without content (`LugosConfigError` "no answer … fits it"), so only the pure function shows it. Also holds the Node coverage threshold of `packages/mcp/src` (see below). | none | — |
| `unit/rounds.test.ts` › starts with a plain tools/call when the call carries nothing | kept | Also shown publicly: every usage test that calls a tool shows the first tools/call without `requestState` or `inputResponses` (FR-MCP6 asserts it). Also holds the Node coverage threshold of `packages/mcp/src` (see below). | none | itself |
| `unit/rounds.test.ts` › keeps the requestState and the round for the retry, with every answer | kept | Also shown publicly: the retry's body is asserted on the wire. Also holds the Node coverage threshold of `packages/mcp/src` (see below). | retry-drops-request-state | `answer-a-server-question` FR-MCP6 and the expired-state test; FR-CF3, and itself |
| `unit/rounds.test.ts` › ends with tool_failed for a server request that is not a form elicitation | kept | Also shown publicly on the wire (URL mode, sampling, nested form). Also holds the Node coverage threshold of `packages/mcp/src` (see below). | tool-error-wrong-code, unanswerable-request-ignored | `follow-rounds-of-questions` FR-MCP7, and itself |
| `unit/rounds.test.ts` › asks the first question in key order, keeping the others pending | kept | Also shown publicly on the wire (two questions out of key order). Also holds the Node coverage threshold of `packages/mcp/src` (see below). | questions-not-in-key-order, question-message-replaced | `follow-rounds-of-questions` FR-MCP7, and itself |
| `unit/tools.test.ts` › keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool | kept | Internal: JSON text cannot carry a non-JSON schema, so no public seam shows the refusal. Also holds the Node coverage threshold of `packages/mcp/src` (see below). | input-schema-not-verbatim | itself, `connect-to-a-server` FR-MCP1, FR-CF5 |
| `unit/tools.test.ts` › gives the structured content, else the content, else an empty array | kept | Also shown publicly through runs (structuredContent, content). Also holds the Node coverage threshold of `packages/mcp/src` (see below). | structured-content-ignored | `connect-to-a-server` FR-MCP1, `read-tool-results` FR-MCP4, and itself |
| `unit/tools.test.ts` › turns an error result into tool_failed with its text parts, or a fixed message without any | kept | Through a run with an SDK server: text parts on separate lines, and the fixed message for an image only; the pure case is kept too. Also holds the Node coverage threshold of `packages/mcp/src` (see below). | is-error-result-not-failed, error-text-dropped, structured-content-ignored, tool-error-wrong-code | `read-tool-results` › isError results with several text parts, and itself |
| `unit/tools.test.ts` › refuses names outside the pattern and duplicates | kept | Also shown publicly through `connectMcp` (a.b, longer than 64, exactly 64, listed twice). Also holds the Node coverage threshold of `packages/mcp/src` (see below). | duplicate-name-accepted | `keep-tool-names-apart` FR-MCP3, and itself |
| `unit/tools.test.ts` › maps a pinned effect whatever the trust, and idempotent only when trusted | kept | Also shown publicly: the whole table is shown through `connectMcp`. Also holds the Node coverage threshold of `packages/mcp/src` (see below). | idempotent-for-read-only | `decide-effects-and-approval` FR-MCP2, and itself |
| `conformance/*.test.ts` (5 files, FR-CF1 to FR-CF5) and their helpers | kept | Standards conformance suites (G-2), ported from the official MCP suite; their helpers `in-process-server.ts`, `rounds.ts`, `runs.ts` and `scenarios.ts` stay with them | protocol-version-not-pinned, input-schema-not-verbatim, tool-error-wrong-code, retry-drops-request-state | themselves |

## Counts

| | Files | Tests |
|---|---|---|
| Before (non-usage tests at `a035bb7`) | 16 | 36 (acceptance 10, conformance 5, unit 21) |
| After | 17 | 36: usage 9 files, 18 tests; conformance 5 files, 5 tests; unit 3 files, 13 tests |

## Node coverage of `packages/mcp/src`

`vitest.config.ts` holds `packages/mcp/src/**` to 90 % of lines and 85 % of branches on Node (`test-node`). The usage tests import `@lugos/mcp`, which resolves to `dist/`, and v8 coverage of `src/` does not count `dist/`: with the acceptance tests and the unit tests removed, `test-node` failed at 88.74 % of lines and 76.39 % of branches. The pure unit tests `unit/rounds.test.ts` and `unit/tools.test.ts` are therefore kept whole (measured on the mcp tests alone: 92.05 % of lines, 87.57 % of branches; `unit/connect.test.ts`, which runs listed tools from `src/`, is not needed for the threshold and stays deleted). This is a property of the M10 design, not of this package: every covered package whose src-importing tests become usage tests loses that coverage. Changing it (an alias of `@lugos/*` to `src/` under Vitest, source maps for `dist/`, or thresholds measured otherwise) is a design decision for the coordinator, not made here.

## Faults

| Report | Caught | Survived |
|---|---|---|
| Baseline (`mcp.baseline.json`) | 37 / 38 | protocol-error-text-dropped |
| Final (`mcp.writer.json`) | 38 / 38 | none |

FR-USE4: every fault caught in the baseline is caught in the final report. The baseline survivor, `protocol-error-text-dropped` (a protocol or transport error during a tool call gives `tool_failed` with the server's text), is now caught by two natural usage tests: `answer-a-server-question` › a server that refuses the retry because its requestState expired (the model reads "requestState expired, ask again"), and `read-tool-results` FR-MCP4 (a server handler that throws: the model reads "the handler broke").

No catalogue entry looks wrong; no `src/` defect was found.

## Exclusions

None: `exclusions.json` is `{}`.
