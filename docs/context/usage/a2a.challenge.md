# Challenge of the `@lugos/a2a` usage suite (M10, T4)

Challenger's report on branch `m10/a2a` at `92396be`. The challenger did not write the suite. Every number below comes from a command run in the pinned Bun image (`oven/bun:1.4.5-slim`), with `--network=none`.

## Replay of the catalogue

`bun scripts/faults.ts a2a` on the committed suite: **40 fault(s): 40 caught, 0 survived, 0 build error(s), 0 error(s)**. This matches the writer's report, test for test. Compared with `a2a.baseline.json`, **no fault caught in the baseline survives** (FR-USE4 and G-1 hold). `signal-not-forwarded` is caught only through `(timeout)` and FR-A2A5, as the writer reports (see C7).

## Faults planted by the challenger

There were 12 faults, none of them in the catalogue. Each one breaks a promise that the README or the guide makes. The catalogue is the JSON block at the end of this file. Result: **7 caught, 5 survived**.

| Id | File | Guarantee | Outcome | Caught by |
|---|---|---|---|---|
| c-schema-extra-properties-allowed | runtime/connect.ts | Input schema is `{ message: string }`, no other property | caught | FR-A2A1 **only** |
| c-nameless-skill-kept | domain/card.ts | A skill without a non-empty name is skipped (README) | **survived** | — |
| c-description-not-trimmed | domain/card.ts | Description of a card without description has no leading blank line | **survived** | — |
| c-origins-entry-path-accepted | runtime/connect.ts | `origins` entries are origins, no path (README) | caught | FR-A2A2 **only** |
| c-fetch-option-unchecked | runtime/connect.ts | No `fetch` rejects with `LugosConfigError` before any request | caught | FR-A2A2 **only** |
| c-url-object-refused | runtime/connect.ts | `url` is "a string or a `URL`" (README, `A2aOptions`) | **survived** | — |
| c-last-interface-selected | domain/card.ts | The **first** JSON-RPC 1.0 interface is selected (README) | **survived** | — |
| c-base64-padding-counted | domain/reply.ts | A raw part reaches the model as its decoded byte count | caught | FR-ACF2, delegate |
| c-skill-line-colon-without-description | domain/card.ts | Skill line is `- <name>` when the skill has no description | **survived** | — |
| c-card-version-dropped | domain/card.ts | `A2aCardInfo.version` | caught | FR-A2A1, connect |
| c-status-text-dropped-from-failure | domain/reply.ts | `tool_failed` holds the agent's status text | caught | FR-A2A4, handle-a-failed |
| c-failure-error-message-dropped | runtime/connect.ts | An A2A, JSON-RPC or HTTP error is named in `tool_failed` | caught | FR-A2A2, FR-A2A4, handle-a-failed, send-credentials |

Coverage confirms that four survivors fall on untested branches. `scripts/ci-local.sh test-node` exits 0, and its report gives `card.ts` 88.67 % of branches with lines 64-66 (skills) and 106-108 (`describe`) uncovered.

## Findings

### C1 (should-fix): FR-A2A1 duplicates `connect-to-a-remote-agent`, and the interoperability reason does not hold for it

- **Evidence.** `acceptance/connect.test.ts:67-130` and `usage/connect-to-a-remote-agent.test.ts:56-111` assert the same things: card read once under a path, `card` deep-equal (same name, description, version and skills), the same description string, effect `external`, and `LugosConfigError` naming `Weather Agent` and a dotted name. The usage test catches all 5 baseline faults of FR-A2A1 (card-path-trailing-slash-missing, effect-default-read, name-option-unchecked, skill-description-dropped, tool-name-dot-accepted), so FR-A2A1 catches no catalogue fault alone.
- **The interoperability reason.** For this criterion the SDK's server only serves the card JSON (`support/server.ts:127`, `GET` of the card returns `json(200, served)`). A2A-Version and tenant interoperability is FR-ACF3's, a conformance suite kept under G-2.
- **What only FR-A2A1 asserts:** `inputSchema` deep-equal, which carries `additionalProperties: false` (c-schema-extra-properties-allowed is caught by FR-A2A1 only); no `idempotent` and no `validate`; `A2A-Version: 1.0` and the header values on the card request; a valid card name used as the tool name with no `name` option, under a path.
- **Expected change.**
  1. Move the ID to `connect-to-a-remote-agent`: name its first test `FR-A2A1: given …`. The hitl, mcp, a2ui and evals usage suites already carry FR IDs.
  2. Add the assertions above to that test: `toEqual` on the schema, the card request's headers, and a second card named `weather_agent` under a path.
  3. Delete `connect.test.ts` FR-A2A1.

### C2 (should-fix): the M7 F2 regression test is duplicated word for word by `stop-a-delegated-task`

- **Evidence.** `acceptance/execute.test.ts:533-547` calls `tool.execute` directly, aborts in flight, and expects `rejects.toBe(reason)` with one POST. `usage/stop-a-delegated-task.test.ts:285-291` does the same, and even has the same comment about the durable journal. The test's only fault, `abort-becomes-tool-failed`, is caught by both. The SDK server plays no part: the abort happens before any reply.
- **Why G-2 allows the move.** G-2 lets a regression test be "rewritten if useful". The usage test is that rewrite.
- **Expected change.** Mark the usage case as the regression: a comment `Regression: M7 judge, F2`, or a name suffix. Then delete the acceptance test, and update the registry row from "kept" to "rewritten as usage".

### C3 (should-fix): FR-A2A5 catches no fault alone, and two of its three cases are the usage tests

- **Evidence.**
  - The run aborted in flight (`execute.test.ts:470-482`) is `stop-a-delegated-task.test.ts:256-279`, with the same three assertions: `aborted`, methods `['GET','POST']`, and the request's signal aborted.
  - The direct `execute` with a signal already aborted (`execute.test.ts:523-530`) is `stop-a-delegated-task.test.ts:293-300`.
  - The only unique case is the abort during a resumed round (`execute.test.ts:484-521`).
- **Faults.** FR-A2A5 catches aborted-signal-sends (stop), signal-not-forwarded, carry-round-not-advanced (answer) and resume-task-ids-dropped (answer); the usage tests catch them all. The challenger planted `signal-not-forwarded` alone and ran `bun test packages/a2a/test/usage`: `(fail) stop a delegated task > given a remote agent that has not answered yet…` in 0.36 ms.
- **Expected change.** Move FR-A2A5 to `stop-a-delegated-task`, in one test named `FR-A2A5: …`, and add the resumed-round case there: the agent asks, the run resumes, the follow-up hangs, and the run is aborted. Then delete the acceptance FR-A2A5. With C2, `execute.test.ts` keeps FR-A2A3 and FR-A2A4.
- **Caveat for the coordinator.** The Given of FR-A2A5 names `tck-wait`, but its own parenthesis defines the behaviour: "the executor waits; the test `fetch` honours the `Request`'s `signal`". The hand-written `slowAgent` does exactly that. If the Given is read as binding the SDK executor, keep the test and record that reason instead.

### C4 (should-fix): the registry gives the wrong reason for keeping FR-A2A2, FR-A2A3, FR-A2A4 and FR-A2A6 to FR-A2A8

- **Evidence: FR-A2A2.** About 12 of FR-A2A2's 18 cases are in usage tests: the three cross-origin cards, the listed origin, HTTP+JSON, 0.3, 404, 307, the relative URL, a rejecting fetch, the relative `url`, `maxRounds: 0`, and the reserved headers at connection and later. Only the listed-origin tool call reaches the SDK server; the rest are hand-written fixtures (`cardBody`, inline handlers). Its unique cases are the JSON array, the card with no name, the card with no `supportedInterfaces`, the missing `fetch`, and an `origins` entry that is not an origin. c-origins-entry-path-accepted and c-fetch-option-unchecked are caught by FR-A2A2 only.
- **Evidence: the others.** FR-A2A3, FR-A2A4 and FR-A2A6 to FR-A2A8 largely repeat `delegate`, `handle-a-failed` and `answer`. The interoperability evidence the registry cites, against the SDK's own server, is already given by FR-ACF3 (`conformance/versions.test.ts:36-60`), which runs complete, ask and resume, abort and fail against `a2aServer` and must stay under G-2.
- **Expected change.**
  1. Keep these tests: their Givens name the SDK executor's `tck-*` behaviours (`tck-throw`, `tck-multi-turn`, the server's recorded ids), so they cannot move without amending an accepted milestone's criteria, which M10 lists as a non-goal.
  2. Write that reason in the registry instead of "interoperability evidence a hand-written agent does not give".
  3. For FR-A2A2, write "carries FR-A2A2, and the only cases for malformed cards, the missing `fetch` and non-origin `origins` entries".
  4. Separately, a user who writes `origins: ['https://api.weather.test/a2a']` (with a path) is the realistic mistake. Add it to the usage test "given invalid options", one line in `connect-to-a-remote-agent.test.ts:145-154`.

### C5 (should-fix): three promises with no test anywhere

- **c-url-object-refused survives.** The README says `url` is "a string or a `URL`", and the type allows it, but no test passes a `URL`. Expected change: pass `new URL('http://agents.test/weather')` in `connect-to-a-remote-agent.test.ts:59`. The assertions stay the same.
- **c-last-interface-selected survives.** The README promises the **first** eligible interface, and this decides where messages and credentials go. No card in the suite has two eligible interfaces: FR-ACF3's card has only one. Expected change: give the card in `connect-to-a-remote-agent` a second JSON-RPC 1.0 interface after the first, and keep `card.endpoint` asserted.
- **c-nameless-skill-kept survives.** The README says "A skill without a non-empty name is skipped". Expected change: add a skill `{ id: 'x', description: '…' }` without a name to the same card. Its line stays absent from `tool.description` and `card.skills`.

### C6 (nit): the tool description's edge cases are untested

c-description-not-trimmed and c-skill-line-colon-without-description survive. These are a card without a description and a skill without a description, `card.ts:106-108`, uncovered. The README's `- <name>: <description>` leaves the case without a description implicit. Expected change (optional): one skill without a description in the C5 card, asserting `- Alerts`.

### C7 (nit): under `signal-not-forwarded` the usage suite hangs instead of failing by name

With the fault planted, `stop-a-delegated-task` test 1 fails at once, but test 2 (`usage/stop-a-delegated-task.test.ts:287-291`) never settles. `bun test packages/a2a/test/usage` was still running when it was killed at 120 s, and the runner reports only `(timeout)` and FR-A2A5. In CI a regression would hang the job instead of naming the test. Expected change: bound the wait in test 2, for example `it(…, { timeout: 2_000 })`, or a race of `pending` against a short timer that fails with a message. That lets the report name the usage test.

### C8 (nit): wrong test-file count in the registry

`docs/context/usage/a2a.md:52` reads "9 existing + 7 usage = 16 test files". `find packages/a2a/test -name '*.test.ts'` gives 17 files, 8 of them in `usage/`, and the registry's own task table lists 8. Expected: "9 existing + 8 usage = 17 test files". The test counts (17 + 25 = 42) are right.

### C9 (nit): newcomer reading

- `approve-before-a-message-is-sent.test.ts:193-203` is titled "effect: read … runs without asking". A tool with effect `external` and no `needsApproval` also runs without asking, since lugos sets no approval policy. The test therefore shows only `tool.effect === 'read'` and teaches a false contrast. Expected change: retitle it to say what `effect` changes, or merge its one assertion into the first test.
- `delegate-a-task-to-a-remote-agent.test.ts:286` pins core's idempotency-key layout (`/^.+:1:0:0$/`, `runId:step:index`), which is an implementation detail of `@lugos/core`. The README promises only `<idempotencyKey>:<round>`. Expected change: assert `/:0$/`, as `answer-a-remote-agent-question` does.
- The README's usage line (`packages/a2a/README.md:7`) lists "connect, delegate, answer a question, approve, stop, credentials, origins". It leaves out "handle a failed remote task". FR-USE8 is still met.

## Guards checked, no finding

- **`check-criteria`:** `M7 … 25/25 covered`, no duplicated ID.
- **`check-usage`:** `@lugos/a2a .: 5/5 used, 0 excluded, 0 missing`, and `exclusions.json` is `{}`.
- **The deleted `unit/entry-point.test.ts`:** no criterion ID, no issue id, no caught fault. The `api/a2a.d.ts` snapshot pins the entry point. G-1 and G-2 hold.
- **Kept unchanged:** the conformance suites (FR-ACF1 to FR-ACF3), the `denyNetwork` preload and FR-A2A11.
- **Node coverage:** `scripts/ci-local.sh test-node` exits 0. `a2a/src/domain` is at 97.84 % of lines and 87.6 % of branches, `runtime` at 100 % and 97.22 %. This was measured before main's 44883bc, so without the usage tests.
- **Imports:** the usage tests import only `@lugos/a2a`, `@lugos/core`, `@lugos/testing` and `vitest`.
- **Words:** no vendor or framework name appears, and the glossary words are used correctly.

## Challenger's fault catalogue

```json
[
  {
    "id": "c-schema-extra-properties-allowed",
    "file": "packages/a2a/src/runtime/connect.ts",
    "find": "  required: ['message'],\n  additionalProperties: false,",
    "replace": "  required: ['message'],\n  additionalProperties: true,",
    "guarantee": "The tool's input schema is { message: string }, no other property (README, Behaviour: Input)"
  },
  {
    "id": "c-nameless-skill-kept",
    "file": "packages/a2a/src/domain/card.ts",
    "find": "const skillName = isRecord(skill) ? text(skill.name) : undefined",
    "replace": "const skillName = isRecord(skill) && typeof skill.name === 'string' ? skill.name : undefined",
    "guarantee": "A skill without a non-empty name is skipped (README, a2a_unavailable bullet)"
  },
  {
    "id": "c-description-not-trimmed",
    "file": "packages/a2a/src/domain/card.ts",
    "find": ".join('\\n').trim()",
    "replace": ".join('\\n')",
    "guarantee": "The tool's description is the card's description followed by Skills: and one line per skill; a card without description gives no leading blank line"
  },
  {
    "id": "c-origins-entry-path-accepted",
    "file": "packages/a2a/src/runtime/connect.ts",
    "find": "const isOrigin = (entry: string) => URL.canParse(entry) && new URL(entry).origin === entry",
    "replace": "const isOrigin = (entry: string) => URL.canParse(entry)",
    "guarantee": "origins holds origins (scheme://host:port, no path); another value rejects with LugosConfigError (README, A2aOptions)"
  },
  {
    "id": "c-fetch-option-unchecked",
    "file": "packages/a2a/src/runtime/connect.ts",
    "find": "  if (typeof fetch !== 'function') throw new LugosConfigError('connectA2a needs the caller’s fetch')\n",
    "replace": "",
    "guarantee": "fetch is required: without it connectA2a rejects with LugosConfigError before any request (invalid options)"
  },
  {
    "id": "c-url-object-refused",
    "file": "packages/a2a/src/runtime/connect.ts",
    "find": "  if (!URL.canParse(url)) throw new LugosConfigError(",
    "replace": "  if (typeof url !== 'string' || !URL.canParse(url)) throw new LugosConfigError(",
    "guarantee": "url is the agent's base URL, a string or a URL (README, A2aOptions)"
  },
  {
    "id": "c-last-interface-selected",
    "file": "packages/a2a/src/domain/card.ts",
    "find": "card.supportedInterfaces.find(isJsonRpc10)",
    "replace": "card.supportedInterfaces.findLast(isJsonRpc10)",
    "guarantee": "lugos selects the card's first supportedInterfaces entry that is JSONRPC at 1.0 (README, Interface selection)"
  },
  {
    "id": "c-base64-padding-counted",
    "file": "packages/a2a/src/domain/reply.ts",
    "find": "base64.replace(/[=\\s]/g, '')",
    "replace": "base64.replace(/\\s/g, '')",
    "guarantee": "A raw part reaches the model as its decoded byte count (README, The value)"
  },
  {
    "id": "c-skill-line-colon-without-description",
    "file": "packages/a2a/src/domain/card.ts",
    "find": "`- ${skill.name}${skill.description === undefined ? '' : `: ${skill.description}`}`",
    "replace": "`- ${skill.name}: ${skill.description ?? ''}`",
    "guarantee": "Each skill line is - <name>: <description>, the name alone when the skill has no description"
  },
  {
    "id": "c-card-version-dropped",
    "file": "packages/a2a/src/domain/card.ts",
    "find": "    ...(version !== undefined && { version }),\n",
    "replace": "",
    "guarantee": "A2aCardInfo holds the card's version (README, API surface)"
  },
  {
    "id": "c-status-text-dropped-from-failure",
    "file": "packages/a2a/src/domain/reply.ts",
    "find": "${text === '' ? '' : `: ${text}`}",
    "replace": "",
    "guarantee": "A failed task's tool_failed message holds the agent's status text (Failure cases)"
  },
  {
    "id": "c-failure-error-message-dropped",
    "file": "packages/a2a/src/runtime/connect.ts",
    "find": "error instanceof Error ? `${error.name}: ${error.message}` : String(error)",
    "replace": "error instanceof Error ? error.name : String(error)",
    "guarantee": "An A2A, JSON-RPC or HTTP error gives tool_failed naming the error (Failure cases)"
  }
]
```

## Answer

Writer's single round (T4, lugos-aj9.4). Main was merged into the branch first (merge, not rebase). All fixes are in the commit "Answer the a2a challenge"; test names are quoted from `packages/a2a/test/usage/`.

- **C1, fixed.** FR-A2A1 is now the first test of `connect-to-a-remote-agent`, under the same name. It asserts the whole *then* clause: `inputSchema` deep-equal (so `additionalProperties: false`), no `idempotent`, no `validate`, the card request's `Authorization`, `X-Tenant-Hint` and `A2A-Version: 1.0`, the callback read once, `LugosConfigError` for no name and for `a.b`, and the second card, `weather_agent`, read under `/agents/weather`. The acceptance FR-A2A1 is deleted. `check-criteria` gives M7 25/25 covered, with no duplicate.
- **C2, fixed.** The third test of `stop-a-delegated-task` carries the comment `Regression: M7 judge, F2` and asserts exactly the signal's reason and one POST. The acceptance test is deleted, and the registry row reads "rewritten as usage".
- **C3, partly fixed, as the coordinator ruled.** FR-A2A5 stays in `acceptance/execute.test.ts`: its Given names the SDK executor's `tck-wait`, and the criteria of an accepted milestone are not amended. The resumed-round abort was added to the usage suite: "given a run resumed with the person's reply to a remote question, when its signal aborts while the reply is in flight…".
- **C4, fixed.** The registry now gives the real reason for each kept test: the Givens name the in-process server or the `tck-*` behaviours, so the tests cannot move without amending accepted criteria. FR-ACF3 is named as the interoperability evidence. FR-A2A2's row names its only cases (malformed cards). "given invalid options" now also covers an `origins` entry with a path and a missing `fetch` (the latter through `@ts-expect-error`), so c-origins-entry-path-accepted and c-fetch-option-unchecked are caught by a usage test too.
- **C5, fixed.** The new test "given a card with several interfaces, no description, a skill with an empty name and one without a description, when connectA2a connects with a URL object…" connects with a `URL` object. It serves an HTTP+JSON interface first, then a JSON-RPC interface at 1.0.1 with a tenant, then a second JSON-RPC 1.0 interface, and asserts that the first eligible one is selected. It also has a skill with `name: ''`, which is skipped. Note: a skill with no `name` key at all is skipped even under c-nameless-skill-kept, so the test uses an empty name, which is what the README's "non-empty" means.
- **C6, fixed.** The same card has no description and a skill without one. The tool's description is asserted as `Skills:\n- Forecast: …\n- Alerts`.
- **C7, fixed.** `stop-a-delegated-task` waits at most one second for each run or `execute` to settle (`settled`), then fails with `still pending`. In the final catalogue run, `signal-not-forwarded` is caught by name by `stop a delegated task`, not only by FR-A2A5's `(timeout)`.
- **C8, fixed.** The registry now reads "9 existing + 8 usage = 17 test files" after T3, and "15 existing + 26 usage = 41" after T4.
- **C9, fixed.**
  - The effect test is retitled to "…then its tool and its approval requests declare read instead of external". With `needsApproval: true`, it now shows that the approval request's `effect` is `read`.
  - The messageId is asserted as `/:0$/`.
  - The README's usage line now lists "handle a failed task".

**Replays on the final suite**

| Run | Result | Report |
|---|---|---|
| Catalogue | 40 caught, 0 survived; each fault is caught by at least one usage test | `a2a.writer.json` |
| The challenger's 12 faults | 12 caught, 0 survived; each is caught by at least one usage test | `a2a.challenger.json` |

**Coverage.** The usage tests alone, on Node 22 with `@lugos/*` aliased to `src/`, cover `a2a/src` at 97.76 % of lines and 91.08 % of branches.
