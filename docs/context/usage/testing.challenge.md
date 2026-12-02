# Challenge: `@lugos/testing` usage suite (M10 T4)

Challenger: T4, task lugos-aj9.4, on branch `m10/testing` at `cc794ab`. Writer's claims checked: 53/53 faults caught, 28/28 exports used, no contract case removed, four contract-suite tests dropped as duplicates.

## Replay of the catalogue (FR-USE4, G-1)

`bun scripts/faults.ts testing` in the pinned Bun 1.4.5 image, on the committed suite: **53 fault(s): 53 caught, 0 survived, 0 build error(s), 0 error(s)**. Every fault caught in `testing.baseline.json` is caught now; the nine baseline survivors are caught too. No baseline-caught fault survives.

Other checks, all reproduced:

- `bun test packages/testing/test`: 132 pass, 0 fail, 16 files (registry says 132).
- `check-usage`: `.` 17/17, `./deny-network` 3/3, `./contracts` 8/8, 0 excluded, 0 missing. `exclusions.json` is `{}`.
- `check-criteria`: green; every criterion ID of the old tests (FR-K1..K4, FR-AU6, FR-A4, FR-EP3, FR-R6, FR-CV5, FR-IK7, FR-RS1) is still carried.
- `scripts/ci-local.sh test-node`: exit 0. `@lugos/testing` is not in the `COVERED` list of `vitest.config.ts`, so no threshold applies to it; the core thresholds are untouched (no core test changed).
- No test file imports `src/` or a relative path except `contracts/` → `./support/*` (kept internal files).
- No regression issue id (`lugos-xxx`) in the deleted tests. The plain-arithmetic regression (`Math.hypot`) is kept as its own usage test. The suite-wide `denyNetwork` preload is unchanged.
- README links `test/usage/` (FR-USE8). No vendor or framework name in the usage tests, README or registry.

### The four deleted contract-suite tests (G-2)

| Deleted test | Still guarded by | Verdict |
|---|---|---|
| `store-contracts`: "passes against memoryConversationStore" | `check-a-conversation-store-with-the-contract.test.ts:33-35` (each case registered) and FR-CV5 (`expect(await failing(cases)).toEqual([])`) | duplicate, fine |
| `store-contracts`: "passes every case against the reference store" | FR-RS1 in `contracts/run-store-contract.test.ts` asserts the reference store passes every case | duplicate, fine |
| `contracts`: "starts the tool-call reply with a provider-data part" | `check-a-model-port-with-the-contract.test.ts:116` | duplicate, fine |
| `contracts`: "fixes a text reply and a reply with one forced tool call, without a signal" | `check-a-model-port-with-the-contract.test.ts:112-117`, **minus one assertion** | not a full merge: see C1 |

## Challenger faults

Planted with the runner (catalogue swapped in, then `git checkout scripts/faults/testing.json`; tree clean afterwards). **12 planted, 0 caught, 12 survived.** All break a guarantee the README or the guide states and a user meets through the public API.

| Id | File | Guarantee | Outcome |
|---|---|---|---|
| ch-record-keeps-cookie-headers | src/index.ts | record redacts cookie headers (README "token and cookie headers") | survived |
| ch-record-keeps-auth-token-headers | src/index.ts | record redacts token headers (`x-auth-token`) | survived |
| ch-record-keeps-a-key-in-the-url | src/index.ts | record redacts key-like values in URLs (README) | survived |
| ch-record-keeps-a-key-in-a-form-field | src/index.ts | record redacts key-like values in bodies, multipart text fields included | survived |
| ch-record-writes-status-200 | src/index.ts | a recorded 429/500 replays with its status | survived |
| ch-replay-drops-response-headers | src/index.ts | replay serves the recorded response headers | survived |
| ch-replay-serves-empty-body-as-text | src/index.ts | a recorded empty response (204) replays | survived |
| ch-record-keeps-content-encoding | src/index.ts | a recorded gzip response replays as the decoded text | survived |
| ch-record-unpadded-file-numbers | src/index.ts | files are `<nnn>-…`, so the 10th identical exchange replays after the 9th | survived |
| ch-replay-ignores-the-query-string | src/index.ts | replay matches on the URL, query included (README) | survived |
| ch-scenario-offers-another-tool | src/contracts.ts | the tool-call scenario offers `get_weather`, the tool its `toolChoice` forces | survived |
| ch-denynetwork-restore-keeps-an-added-global | src/deny-network.ts | `restore()` removes a global that did not exist before (EventSource on Node 22, and on Bun: `'EventSource' in globalThis` is `false` in the image) | survived |

## Findings

**C1 — blocking (G-1).** The merged `modelPortScenarios` case lost `expect(tool?.request.tools.map((t) => t.name)).toEqual(['get_weather'])` (old `unit/contracts.test.ts:41`). The old test caught `ch-scenario-offers-another-tool`; no final test does. G-1 removes a test only when every fault it caught is still caught; the catalogue simply had no entry for it. Scenario requests are what providers record cassettes against, so this matters. Change: add the assertion back to `check-a-model-port-with-the-contract.test.ts:112-117` (and say in the registry that the merge is complete).

**C2 — should-fix (security promise, untested).** Four redaction promises in the README have no usage test: cookie headers, token headers, key-like values in the URL, key-like values in a multipart text field (faults 1 to 4 survive). "Record cassettes without secrets" is the page for this task. Change: in `record-http-exchanges-without-secrets.test.ts`, send `Cookie`, `Set-Cookie` (response), `x-auth-token`, a URL `?api_key=<sk-…>` and a form field holding a key, and assert none is in the file (`findKeyLike(written)` empty plus `not.toContain` on each value).

**C3 — should-fix.** Replay fidelity has no test for the response status, the response headers or the query string: every recorded test uses status 200 and checks only `status`/`text`, and no URL has a query (faults 5, 6, 10 survive). Change: in `replay-recorded-http-exchanges.test.ts`, record a `429` with `content-type: application/json` at `…?page=2`, then assert the replayed status and `content-type`, and that `?page=3` finds no cassette.

**C4 — should-fix.** Empty and compressed responses: replaying a recorded `204` and a recorded `content-encoding: gzip` response is untested (faults 7, 8 survive). Both are common in HTTP adapters. Change: one test recording a 204 with no body and a response with `content-encoding: gzip`, then replaying both (status, empty text, decoded text).

**C5 — should-fix.** `ch-denynetwork-restore-keeps-an-added-global` survives because the suite-wide preload denial has already defined `EventSource`, so FR-K2 compares against the preload's stand-in, never against "absent". The promise "restore puts the previous globals back" for a global that did not exist is unguarded. Change: in `forbid-network-access-in-tests.test.ts`, inside an outer denial, delete `EventSource`, install and restore a denial, and assert `'EventSource' in globalThis` is `false` (then let the outer denial's restore run).

**C6 — should-fix (user task without a usage test).** The guide's "Failure cases" show what an *agent run* returns when the script is too short (`result.error` with the fakeModel message) and when a turn has no `finish` part (`run.error` code `model_incomplete`). The usage tests show only the port-level throw (`script-a-model.test.ts:52`). A reader who learns from the tests (FR-USE7) never sees `model_incomplete`. The suite-wide pattern (one denial in a preload file, `attempts` checked after each test) is described in a comment (`forbid-network-access-in-tests.test.ts:3-6`) but not shown. Change: add the agent-level failure test to `script-a-model.test.ts` (assert the `code`), and show the preload plus `afterEach(() => expect(denial.attempts).toEqual([]))` shape.

**C7 — nit.** `ch-record-unpadded-file-numbers` survives: the `<nnn>-<method>-<path>.json` name the README documents is never asserted (`onlyCassette` ignores the name). Change: assert the file name `001-post-v1-chat.json` in FR-K4.

**C8 — nit.** Stale path: `check-a-run-store-with-the-contract.test.ts:8` points to `test/acceptance/run-store-contract.test.ts`, now `test/contracts/run-store-contract.test.ts`.

**C9 — nit (glossary).** `script-a-model.test.ts:51` "naming the call" should say *model call*; `forbid-network-access-in-tests.test.ts:73` "a late second call" (a call of `restore()`) reads better as "a second `restore()`".

## Challenger catalogue (JSON)

```json
[
  {
    "id": "ch-record-keeps-cookie-headers",
    "file": "packages/testing/src/index.ts",
    "find": "const SECRET_HEADER = /authorization|api-key|auth-token|cookie/i",
    "replace": "const SECRET_HEADER = /authorization|api-key|auth-token/i",
    "guarantee": "recordReplay record: cookie headers (Cookie, Set-Cookie) are written as [REDACTED] (README: 'token and cookie headers').",
    "outcome": "survived"
  },
  {
    "id": "ch-record-keeps-auth-token-headers",
    "file": "packages/testing/src/index.ts",
    "find": "const SECRET_HEADER = /authorization|api-key|auth-token|cookie/i",
    "replace": "const SECRET_HEADER = /authorization|api-key|cookie/i",
    "guarantee": "recordReplay record: token headers such as x-auth-token are written as [REDACTED] (README).",
    "outcome": "survived"
  },
  {
    "id": "ch-record-keeps-a-key-in-the-url",
    "file": "packages/testing/src/index.ts",
    "find": "        url,\n        headers: headersOf(request.headers, /^$/, secret),",
    "replace": "        url: request.url,\n        headers: headersOf(request.headers, /^$/, secret),",
    "guarantee": "recordReplay record: a key-like value in the URL (?api_key=...) is redacted in the cassette (README: 'every key-like value in URLs').",
    "outcome": "survived"
  },
  {
    "id": "ch-record-keeps-a-key-in-a-form-field",
    "file": "packages/testing/src/index.ts",
    "find": "? { name, value: redact(decoder.decode(content)) }",
    "replace": "? { name, value: decoder.decode(content) }",
    "guarantee": "recordReplay record: a key-like value in a multipart text field is redacted (README: 'every key-like value in ... bodies').",
    "outcome": "survived"
  },
  {
    "id": "ch-record-writes-status-200",
    "file": "packages/testing/src/index.ts",
    "find": "status: upstream.status,",
    "replace": "status: 200,",
    "guarantee": "recordReplay record: the cassette keeps the response status, so a recorded 429 or 500 replays as such.",
    "outcome": "survived"
  },
  {
    "id": "ch-replay-drops-response-headers",
    "file": "packages/testing/src/index.ts",
    "find": "headers: strings(value.response.headers),",
    "replace": "headers: {},",
    "guarantee": "recordReplay replay: the recorded response headers (content-type...) are served back.",
    "outcome": "survived"
  },
  {
    "id": "ch-replay-serves-empty-body-as-text",
    "file": "packages/testing/src/index.ts",
    "find": "new Response(body === '' ? null : body, { status, headers })",
    "replace": "new Response(body, { status, headers })",
    "guarantee": "recordReplay replay: a recorded empty response, such as a 204, replays (a null-body status cannot carry a body).",
    "outcome": "survived"
  },
  {
    "id": "ch-record-keeps-content-encoding",
    "file": "packages/testing/src/index.ts",
    "find": "/^(?:content-encoding|content-length|transfer-encoding)$/i",
    "replace": "/^(?:content-length|transfer-encoding)$/i",
    "guarantee": "recordReplay: a recorded gzip response replays as the decoded text it was read as (content-encoding is not written).",
    "outcome": "survived"
  },
  {
    "id": "ch-record-unpadded-file-numbers",
    "file": "packages/testing/src/index.ts",
    "find": "String(++count).padStart(3, '0')",
    "replace": "String(++count)",
    "guarantee": "recordReplay record: files are <nnn>-<method>-<path>.json, so the 10th identical request sorts after the 9th on replay.",
    "outcome": "survived"
  },
  {
    "id": "ch-replay-ignores-the-query-string",
    "file": "packages/testing/src/index.ts",
    "find": "redact(cassette.request.url) === url &&",
    "replace": "redact(cassette.request.url).split('?')[0] === url.split('?')[0] &&",
    "guarantee": "recordReplay replay: a cassette matches on the URL, query string included (README: 'matches the method, URL and normalized body').",
    "outcome": "survived"
  },
  {
    "id": "ch-scenario-offers-another-tool",
    "file": "packages/testing/src/contracts.ts",
    "find": "name: 'get_weather',\n          description",
    "replace": "name: 'weather',\n          description",
    "guarantee": "modelPortScenarios: the tool-call scenario offers get_weather, the tool its toolChoice forces (deleted modelPortScenarios case).",
    "outcome": "survived"
  },
  {
    "id": "ch-denynetwork-restore-keeps-an-added-global",
    "file": "packages/testing/src/deny-network.ts",
    "find": "else Reflect.deleteProperty(globalThis, name)",
    "replace": "else void name",
    "guarantee": "denyNetwork restore: a global that did not exist before (EventSource on Node 22) is removed again, so restore puts the previous globals back (FR-K2).",
    "outcome": "survived"
  }
]
```

## Answer

Writer, T4 answer round (lugos-aj9.4). All changes are in usage tests or text; no `src/` change. The catalogue reran with 53/53 caught; the challenger faults reran with 11/12 caught on Bun ([testing.challenger-faults.json](testing.challenger-faults.json)).

| Finding | Answer |
|---|---|
| C1 | Fixed: `check-a-model-port-with-the-contract.test.ts`, scenarios test, asserts `tool.request.tools` names `['get_weather']`. ch-scenario-offers-another-tool caught. Registry says the merge is complete. |
| C2 | Fixed: `record-http-exchanges-without-secrets.test.ts`, new test "given cookies, a token header, a key in the URL and a key in a form field…": `cookie`, `set-cookie`, `x-auth-token` are `[REDACTED]`, the URL reads `?api_key=[REDACTED]`, the form field value is `[REDACTED]`, no value in the file, `findKeyLike` empty. Faults 1 to 4 caught. |
| C3 | Fixed: `replay-recorded-http-exchanges.test.ts`, new test "given a recorded 429 with JSON headers at a URL with a query…": status 429, `content-type` and `retry-after` served back, `?page=3` rejected before `?page=2` is consumed. Faults 5, 6, 10 caught. |
| C4 | Fixed: same file, new test "given a recorded 204 and a response the service sent compressed…": 204 with empty text; the decoded text with no `content-encoding` header left. ch-record-keeps-content-encoding caught. ch-replay-serves-empty-body-as-text survives on Bun only: Bun accepts `new Response('', { status: 204 })`, so the fault is equivalent there; on Node 22 that constructor throws, and Vitest fails this test with the fault planted by hand (checked, sources restored). |
| C5 | Fixed: `forbid-network-access-in-tests.test.ts`, new test "given a runtime without EventSource…": inside an outer denial, `EventSource` is deleted, a denial installed and restored, `'EventSource' in globalThis` is `false`. Fault 12 caught. |
| C6 | Fixed: `script-a-model.test.ts`, new test: a too-short script ends the run with `run.error` and the fakeModel message, a turn without `finish` with code `model_incomplete`. `forbid-network-access-in-tests.test.ts` now shows the suite-wide shape (one denial, `afterEach` check of new attempts, `restore` in `afterAll`) as a `describe`. |
| C7 | Fixed: FR-K4 asserts `readdirSync(dir)` is `['001-post-v1-chat.json']`. ch-record-unpadded-file-numbers caught. |
| C8 | Fixed: path now `test/contracts/run-store-contract.test.ts`. |
| C9 | Fixed: "naming the model call"; "a second restore()". |
