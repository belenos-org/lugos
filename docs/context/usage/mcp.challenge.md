# @lugos/mcp: challenge of the usage suite (M10, T4)

Challenger's report on the suite at `32366d3` (branch `m10/mcp`), for task lugos-aj9.4. The writer's claims checked: 38/38 catalogue faults caught (the baseline survivor `protocol-error-text-dropped` now caught), `check-usage` 5/5, 36 tests before and after, 13 unit tests kept for the Node coverage threshold. Two coordinator rulings are taken as given, not findings: importing `zod` in a usage test is allowed, and internal tests kept only for the `src/` coverage threshold are allowed (a T5 matter).

## Replay of the catalogue

`bun scripts/faults.ts mcp --out <scratchpad>/mcp.challenge-faults.json`, in the pinned Bun image, on the committed suite: **38 fault(s): 38 caught, 0 survived, 0 build error(s), 0 error(s)**. The outcome is the same as `mcp.writer.json` for every fault.

- **Caught in the baseline but not now (G-1):** none.
- **The baseline survivor** `protocol-error-text-dropped` is caught by `read-tool-results` FR-MCP4 and `answer-a-server-question` › expired requestState, as the registry says.
- **Every fault is caught by at least one usage test.** Ten faults are also caught by kept unit or conformance tests, but none depends on them alone: `idempotent-for-read-only`, `duplicate-name-accepted`, `input-schema-not-verbatim`, `is-error-result-not-failed`, `error-text-dropped`, `structured-content-ignored`, `tool-error-wrong-code`, `retry-drops-request-state`, `questions-not-in-key-order`, `unanswerable-request-ignored` and `question-message-replaced` each have a usage test among their failures.

## Other claims checked

| Claim | Check | Result |
|---|---|---|
| 36 tests before and after | `it(` counted at `a035bb7` and `HEAD` | 36 in 16 files, then 36 in 17 files (usage 18, conformance 5, unit 13) |
| `check-usage` | `bun scripts/check-usage.ts` | `@lugos/mcp .: 5/5 used, 0 excluded, 0 missing` |
| Criterion IDs carried (G-1) | `bun scripts/check-criteria.ts` | exit 0; M6 covered; FR-MCP1 to FR-MCP10 each in a usage test title |
| Regression tests (G-2) | the tests added by `c973b5c` ("Fix the M6 judge findings with tests"): pinned version, declared capabilities, effects under a prefix, default `maxRounds`, ids across connections, `distinctIds` | each is carried: FR-MCP9, FR-MCP6 (capabilities on every request), FR-MCP2 (`ops_` prefix), `follow-rounds-of-questions` › no maxRounds, `connect-to-a-server` › IdGen, and `unit/distinct-ids.test.ts` kept |
| Conformance suites and `denyNetwork` (G-2) | `git diff 67d009e..HEAD -- packages/mcp/test/conformance` | unchanged; `denyNetwork` still in FR-CF5 |
| Node coverage threshold | `scripts/ci-local.sh test-node` | exit 0, 802 tests passed. `mcp/src/runtime/connect.ts` is at 78.43 % of lines and 66.66 % of branches, because only the kept unit tests count. Coordinator's T5 matter, not a finding here |
| README links the usage tests (FR-USE8) | `packages/mcp/README.md:7` | yes |
| Imports | `grep` of the usage tests | only `@lugos/*` entry points, `vitest` and `@modelcontextprotocol/server` |
| Words, vendor names | `grep` of the usage tests, the README and the registry | *tool call* and *step* used correctly; no framework or vendor named |
| `JSON.stringify(approvals)` in FR-MCP10 is not vacuous | `memoryApprovalStore` has `toJSON` (`packages/hitl/src/runtime/memory-store.ts:60`) | it is meaningful |

## Challenger's faults

Twelve faults in `src/`, not in the catalogue. Each is a bug a user would hit through the public API and that the README or the guide promises. They were run with the runner: the catalogue was copied aside, these faults were put in `scripts/faults/mcp.json`, the runner was run, and the file was restored with `git checkout`. The first version of `c-cancellation-not-tagged` did not build (unreachable code), so it was rewritten and run alone.

| Id | File | Guarantee | Outcome |
|---|---|---|---|
| c-include-sees-prefixed-name | `runtime/connect.ts` | `include` receives the name without the prefix | caught (`keep-tool-names-apart` FR-MCP3) |
| c-trust-sees-prefixed-name | `runtime/connect.ts` | a `trust` predicate receives the name without the prefix | **survived** |
| c-needs-approval-sees-prefixed-name | `runtime/connect.ts` | `needsApproval` receives the name without the prefix (the guide gates by `tool.name` with a prefix) | **survived** |
| c-description-falls-back-to-name | `runtime/connect.ts` | each tool has the server's description, and none is invented when the server declares none | **survived** |
| c-close-does-nothing | `runtime/connect.ts` | `close()` ends the connection: a tool called after it sends nothing | **survived** |
| c-retry-drops-arguments | `runtime/connect.ts` | the retry has the same arguments as the first `tools/call` | caught (FR-MCP6) |
| c-max-rounds-option-ignored | `runtime/connect.ts` | `maxRounds` bounds the rounds | caught (FR-MCP7) |
| c-effects-key-checked-after-include | `runtime/connect.ts` | an `effects` key is refused only when it names no *listed* tool | **survived** |
| c-cancellation-not-tagged | `runtime/distinct-ids.ts` | an aborted tool call's `notifications/cancelled` names the request id that the server received | caught, only by `unit/distinct-ids.test.ts` |
| c-question-schema-replaced | `domain/rounds.ts` | the interrupt's elicitation carries the server's `requestedSchema` | caught (FR-MCP6, FR-MCP10) |
| c-answer-checked-against-last-question | `domain/rounds.ts` | each answer is checked against the form of the question it answers | **survived** |
| c-answers-share-last-content | `domain/rounds.ts` | with several questions in one result, each answer goes back under its own question's key | **survived** |

Result: 5 caught, 7 survived, 0 build errors after the rewrite.

## Findings

### C1: should-fix. The prefix-free name that `trust` and `needsApproval` receive is not shown at runtime

**Evidence.**

- `c-trust-sees-prefixed-name` and `c-needs-approval-sees-prefixed-name` survive.
- Every runtime check in `decide-effects-and-approval.test.ts` of what the callbacks receive runs without a prefix (lines 63 to 124). The only test that combines a prefix with these options checks `effects` (lines 90 to 101).
- The second test, `decide-effects-and-approval.test.ts:126`, is titled "…then the name has no prefix…", but it asserts types only. Nothing at runtime backs that title.
- The guide's complete program (`docs/guides/mcp.md`) uses exactly this pattern: `prefix: 'tickets_'` with `needsApproval: (tool) => tool.name !== 'search_tickets'`. Under the fault, the search tool waits for approval, and no usage test fails.
- The rewrite also weakened what is recorded. The deleted `acceptance/effects.test.ts` (at `67d009e`, lines 95, 142 and 157) asserted that `trustSaw`, `approvalSaw` and `includeSaw` each equal the full list of `McpToolInfo`. The new test checks two entries of `trustSaw`, names only for `include`, and does not record what `needsApproval` receives.

**Expected change.** In FR-MCP2, list the tools with a prefix, for example `ops_`, together with `trust`, `needsApproval` and `include` predicates. Record what each predicate receives, and assert that it equals the full unprefixed `McpToolInfo` list. Alternatively, put the guide's `needsApproval` by name under a prefix and assert which tools need approval. Then either remove "the name has no prefix" from the title of the type-only test or back it with that runtime check.

### C2: should-fix. `close()` is never shown to do anything

**Evidence.**

- `c-close-does-nothing`, which replaces `close` with a no-op, survives. Every usage test calls `close()`, but none observes its effect.
- A probe against the built entry point showed what the real `close()` does: a tool executed after `close()` returns `{ code: 'tool_failed', message: 'Not connected' }` and sends no request. The output was `{"n":2,"after":2,"final":2,"out":{"code":"tool_failed","message":"Not connected"},"sent":[]}`.
- Step 7 of the guide promises that "`close()` ends the session with the server".

**Expected change.** In `connect-to-a-server.test.ts`, close the connection, run a model that calls one of its tools, and assert two things: the model receives a `tool_failed` error, and the caller's `fetch` receives no request after `close()`.

### C3: should-fix. Several questions in one result cannot tell answers apart

**Evidence.**

- `c-answer-checked-against-last-question` and `c-answers-share-last-content` survive.
- In `follow-rounds-of-questions.test.ts`, the two questions at lines 144 to 160 use the same form (`ask()`, a boolean `ok`, lines 26 to 37). The helper `deployAnsweringAll` answers every question with the same content `{ ok: true }` (line 77).
- So a lugos that checks the second answer against the first form, or that sends the last answer under every key, passes the test.
- The README promises that the retry carries `inputResponses` `{ <key>: { action: 'accept', content } }` for each question, and that each answer is checked against its form.

**Expected change.** Give the two questions different forms (for example `first` a boolean `ok`, `second` an enum or string `region`) and different answers. To do that, let the helper take content per question, chosen by the elicitation's message. Then assert two things: `inputResponses` maps each key to its own content, and an answer that fits only the other question's form ends the tool call with `input_invalid` and sends no retry.

### C4: should-fix. No usage test denies a server question (or any MCP tool call)

**Evidence.**

- The README section "Server questions" promises: "A denied question is not sent to the server. Denied (or declined, or cancelled), the call ends `denied` and the model receives the denial; the server is not called again".
- The guide's "Failure cases" shows a denied `wipe` tool call.
- No usage test answers an MCP interrupt with `denied`. Every resume in `test/usage/` is `approved`.
- This is core behaviour, so no fault in `packages/mcp/src` can show the gap. It is still a user task named in the README, and it is not in the task table of `mcp.md`.

**Expected change.** Add a test, in `answer-a-server-question.test.ts` or a new task file, in which the operator denies the server's question with a reason. Assert that the model receives `{ code: 'denied', message: <reason> }`, that the server's tool handler ran once, and that no retry `tools/call` is sent. Add the task to the registry's table.

### C5: nit. `effects` together with `include` is not shown

**Evidence.**

- `c-effects-key-checked-after-include` survives.
- The README says that an `effects` key "that names no listed tool rejects". Pinning the effect of a tool that `include` drops is therefore accepted, and no test combines the two options.

**Expected change.** In FR-MCP2, add one line: `list({ include: (tool) => tool.name !== 'bare', effects: { bare: 'read' } })` resolves.

### C6: nit. A tool without a description is not shown

**Evidence.** `c-description-falls-back-to-name` survives. The usage tests list no tool without a description, apart from the hand-written `tools/list` of `read-tool-results` FR-MCP4, which asserts nothing about descriptions.

**Expected change.** In FR-MCP1, give one hand-listed tool no `description`, and assert that it reaches the agent with `description: ''`.

### C7: nit. The registry's reason for keeping `unit/distinct-ids.test.ts` is overstated

**Evidence.**

- The registry says that the transport wrapper's tagging of cancellations is an invariant that "no public seam shows".
- `c-cancellation-not-tagged` is caught only by `unit/distinct-ids.test.ts`.
- The `notifications/cancelled` that an aborted tool call sends goes through the caller's `fetch`, which `abort-a-tool-call.test.ts` already records.

**Expected change.** Either assert in FR-MCP5 that the cancellation's `requestId` equals the id of the `tools/call` that was sent, or reword the registry: the cancellation is visible on the caller's `fetch`, and the unit test is kept for the restoring of response ids and the pass-through.

### C8: nit. Readability

- `read-tool-results.test.ts:411-412` has no blank line between two `it` blocks.
- The title of `read-tool-results.test.ts:277` repeats "a tool_failed error with the server's text" twice. Name the two sources instead: "…the isError text, and the handler's error message…".
- `handle-an-unavailable-server.test.ts:324` declares its own `Fetch` type. An `import type { Fetch } from '@lugos/mcp'` is erased at runtime and would not load the module before the side-effect check, so a reader copying the file would get the public type.
- The title of `connect-to-a-server.test.ts:117` mixes two topics (an `IdGen` and a `URL` object). Its body asserts nothing about the `URL` object beyond the fact that the connection succeeds.

## Summary

There is no blocking finding. The replay matches the writer's report, with 38/38 caught and no G-1 regression. Counts, `check-usage`, `check-criteria`, the G-2 suites and FR-USE8 are as claimed. Seven of the challenger's twelve faults survive, and they lead to four should-fix findings (C1 to C4) and four nits (C5 to C8).

## Challenger's fault catalogue

The `c-cancellation-not-tagged` entry is the version that builds.

```json
[
  {
    "id": "c-include-sees-prefixed-name",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "tools.filter(({ info }) => include(info))",
    "replace": "tools.filter(({ info }) => include({ ...info, name: prefix + info.name }))",
    "guarantee": "include receives McpToolInfo whose name is the server's name, without the prefix"
  },
  {
    "id": "c-trust-sees-prefixed-name",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "typeof trust === 'function' ? trust(info) : trust",
    "replace": "typeof trust === 'function' ? trust({ ...info, name: prefix + info.name }) : trust",
    "guarantee": "A trust predicate receives McpToolInfo whose name is the server's name, without the prefix"
  },
  {
    "id": "c-needs-approval-sees-prefixed-name",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "const approval = needsApproval?.(info)",
    "replace": "const approval = needsApproval?.({ ...info, name: prefix + info.name })",
    "guarantee": "needsApproval receives McpToolInfo whose name is the server's name, without the prefix (the guide's program gates by tool.name with a prefix)"
  },
  {
    "id": "c-description-falls-back-to-name",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "description: info.description ?? '',",
    "replace": "description: info.description ?? info.name,",
    "guarantee": "Each tool has the server's description: none invented when the server declares none"
  },
  {
    "id": "c-close-does-nothing",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "return { tools: toolsOf(listed, options, call), close: () => client.close() }",
    "replace": "return { tools: toolsOf(listed, options, call), close: async () => {} }",
    "guarantee": "close() ends the connection with the server: a tool called after close sends nothing"
  },
  {
    "id": "c-retry-drops-arguments",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "const params = { name: tool.name, arguments: input, ...retry }",
    "replace": "const params = { name: tool.name, arguments: retry.inputResponses === undefined ? input : {}, ...retry }",
    "guarantee": "The retry goes out with the same arguments as the first tools/call"
  },
  {
    "id": "c-max-rounds-option-ignored",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "step = nextOf(result, round, maxRounds)",
    "replace": "step = nextOf(result, round, 10)",
    "guarantee": "maxRounds bounds the input_required results one tool call accepts"
  },
  {
    "id": "c-effects-key-checked-after-include",
    "file": "packages/mcp/src/runtime/connect.ts",
    "find": "if (!tools.some(({ info }) => info.name === name))",
    "replace": "if (!tools.filter(({ info }) => include(info)).some(({ info }) => info.name === name))",
    "guarantee": "An effects key is refused only when it names no listed tool: pinning a tool that include drops is accepted"
  },
  {
    "id": "c-cancellation-not-tagged",
    "file": "packages/mcp/src/runtime/distinct-ids.ts",
    "find": "requestId: tag + JSON.stringify(params.requestId)",
    "replace": "requestId: params.requestId",
    "guarantee": "An aborted tool call's notifications/cancelled names the request id the server received"
  },
  {
    "id": "c-question-schema-replaced",
    "file": "packages/mcp/src/domain/rounds.ts",
    "find": "done(toolElicitation({ message, requestedSchema }, carry))",
    "replace": "done(toolElicitation({ message, requestedSchema: { type: 'object' } }, carry))",
    "guarantee": "The interrupt's elicitation carries the server's requestedSchema"
  },
  {
    "id": "c-answer-checked-against-last-question",
    "file": "packages/mcp/src/domain/rounds.ts",
    "find": "const issues = checkElicitation(asked.requestedSchema, answer)",
    "replace": "const issues = checkElicitation((rest[rest.length - 1] ?? next ?? asked).requestedSchema, answer)",
    "guarantee": "Each answer is checked against the form of the question it answers"
  },
  {
    "id": "c-answers-share-last-content",
    "file": "packages/mcp/src/domain/rounds.ts",
    "find": "      { action: 'accept' as const, content },",
    "replace": "      { action: 'accept' as const, content: answer },",
    "guarantee": "Several questions in one result: each answer goes back under its own question's key"
  }
]
```

## Answer

The writer's single round (lugos-aj9.4). Main is merged first (`c85344b`). The test changes are in `7d8f3da`; the registry and reports are in the commit that adds this section. Replay on the final suite: the catalogue catches 38 of 38 (`mcp.writer.json`), and the challenger's faults 12 of 12 (`mcp.challenger-faults.writer.json`; the catalogue was swapped in, then restored with `git checkout`).

| Finding | Answer |
|---|---|
| C1 | **Fixed.** FR-MCP2 now lists the tools under `prefix: 'ops_'` for the `trust`, `needsApproval` and `include` predicates. Each records what it receives, and each record equals the full unprefixed `McpToolInfo` list (`declared`). `needsApproval` also gates by name (`tool.name !== 'ro'`), the guide's pattern. The type-only test no longer claims "no prefix" in its title. `c-trust-sees-prefixed-name` and `c-needs-approval-sees-prefixed-name` are caught. |
| C2 | **Fixed.** New test in `connect-to-a-server`: after `close()`, a run's tool call gives the model `tool_failed`, and the caller's `fetch` receives no request. `c-close-does-nothing` is caught. |
| C3 | **Fixed.** In FR-MCP7, the two questions have different forms (a boolean `ok` and an enum `region`), and the helper answers by message. The retry carries each answer under its own key. A boolean answer to the region question ends the tool call with `input_invalid` and no retry. `c-answer-checked-against-last-question` and `c-answers-share-last-content` are caught. |
| C4 | **Fixed.** New test in `answer-a-server-question`: the operator denies the question with a reason. The model receives `{ code: 'denied', message: <reason> }`, the handler ran once, and one `tools/call` was sent. The registry's task row now reads "Answer or deny a server's question". |
| C5 | **Fixed.** FR-MCP2: `include` dropping `bare` together with `effects: { bare: 'read' }` resolves. `c-effects-key-checked-after-include` is caught. |
| C6 | **Fixed.** FR-MCP1's `ping` has no description and reaches the agent with `''`. `c-description-falls-back-to-name` is caught. |
| C7 | **Rejected as stated; the registry is reworded.** A probe in FR-MCP5 recorded every body the caller's `fetch` sent around an aborted tool call: `server/discover`, `tools/list` and `tools/call`, with no `notifications/cancelled`, even 50 ms after the abort. The 2026-07-28 HTTP transport has one stream per request and cancels a tool call by aborting that request (which FR-MCP5 asserts). So the tagging of cancellations cannot be observed through the public API. `unit/distinct-ids.test.ts` stays as its sole guard, and the registry now says so. |
| C8 | **Fixed:** the blank line, the FR-MCP4 title (now naming the isError text and the handler's error message), `import type { Fetch } from '@lugos/mcp'` in FR-MCP9, and the IdGen test, whose title now names the URL object and which asserts that every request went to that URL. |

Coverage: following `44883bc`, the unit tests kept only for coverage are removed. `unit/rounds.test.ts` keeps two tests (a foreign carry, and an approval without content, which core refuses before mcp sees it). `unit/tools.test.ts` keeps one (an `inputSchema` that is not JSON). Each is the sole guard of its case. Tests go from 36 to 30: 20 usage, 5 conformance and 5 unit. The usage tests alone cover 96.68 % of `packages/mcp/src` lines and 82.6 % of its branches; the whole mcp suite covers 100 % and 97.51 %.
