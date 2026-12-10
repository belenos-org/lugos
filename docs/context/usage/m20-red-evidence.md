# M20 — first tests observed red (FR-MED20)

Each criterion's first test is written before the code it drives, and run while that code does
not exist yet or is a stub returning an empty value, so that it fails on its own assertion. Each
row is written before the code. `scripts/test/m20-evidence.test.ts` (`FR-MED20:`) checks that
each row names a criterion of M20 and a first test that exists and carries the criterion's ID,
its base commit and its first failing assertion; once M20 is in exit, it also checks that every
criterion has a row. A criterion whose first red came in two tasks (FR-MED9, FR-MED10, FR-MED19)
may have one row per task.

## Gates (T1)

The pin window, the files M20 may change, FR-GOV1's amendment, the size tripwires and this
record's reader (ADR 0025 §10 and §11). The gate tests run with `bun test <file>` in the pinned
Bun image; the base is the commit the task started from.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED0 | `scripts/test/m20-evidence.test.ts` (`FR-MED0:`) | `windowProblems`, `baseProblems` and `currentFiles` of the test as stubs (`[]`, `[]`, `{}`) | `b4e3018d` | `toEqual` on the planted window holding an M20 entry while M19 is in exit: `[]` against `conformance/unpinned.json: holds M20 entries while M19 is "in exit (10 Dec)", not done` |
| FR-MED22 | `scripts/test/m20-evidence.test.ts` (`FR-MED22:`) | `windowProblems` as a stub (`[]`); then, with it written, `coreAmendmentProblems` of `scripts/lib/frozen.ts` as a stub (`[]`) | `b4e3018d` | `toEqual` on the planted entry for `packages/core/src/x.ts` citing an agent's row (`(agent) M20 T1 …`): `[]` against the one problem naming that file and the row it cites; then `toEqual` on a planted `api/core.d.ts` row and `CORE_LINES` 2,340 under an M16 decision: `[]` against the two problems naming `api/core.d.ts` and `CORE_LINES` |
| FR-MED21 | `scripts/test/m20-evidence.test.ts` (`FR-MED21:`) | `M20_SIZES` empty and `sizeProblems` as a stub (`[]`) | `b4e3018d` | `toEqual` on `M20_SIZES`: `{}` against the four packages of ADR 0025 §11; then, with them registered, `toEqual` on the planted sizes: `[]` against core above its tripwire of 2,360, otel's target 690, tools' target raised to 650 and evals above 1,500 |
| FR-MED20 | `scripts/test/m20-evidence.test.ts` (`FR-MED20:`) | this record, and `recordRows` and `recordProblems` of the test as stubs (`[]`) | `b4e3018d` | `toBe` on the record's existence: `false` against `true`; then, with the record written, `toBeGreaterThan` on its rows: `0` against `0` |

FR-GOV1 (M14), amended in the same task: `scripts/test/m14-evidence.test.ts` now asserts
`coreAmendmentProblems(CORE_AMENDED, CORE_LINES, 2229, "Maintainer: M20 approved")` instead of
"`CORE_AMENDED` never lists `api/core.d.ts`"; its planted cases are FR-MED22's above, observed
red against the stub before the function was written.

## T10 (`lugos-b1o`): each published release keeps its own pin

No M20 criterion: T10 is a task the maintainer added to the window (decisions, 10 Dec,
"Maintainer: M19 accepted"). Its first test, `scripts/test/compatibility.test.ts` ("shows for a
published release the pin it was built at, not the current pin, at any pin"), ran at `3a280f69`
before `follows` and `Release.pin` existed and failed on its first assertion: `toContain` of
``| Python | 0.1.0 | PyPI | `91128970` | 966 of 972 | none |`` against a matrix whose Python row
named the current pin `311895a3`.
## Maintainer's amendment (10 Dec)

The row "Maintainer: M20 core size, the ag-ui usage test and T11 (`lugos-5jr`)": the core's M20
target and tripwire, the one ag-ui usage test T2 may change, and T11's window entries. The cases
were added to the existing tests and run with `bun test scripts/test/m20-evidence.test.ts` in the
pinned Bun image, with the decisions row already written.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED21 | `scripts/test/m20-evidence.test.ts` (`FR-MED21:`) | `M20_SIZES` with core at 2,375 / 2,360 | `0312ad1d` | `toEqual` on `M20_SIZES`: core `{ target: 2375, tripwire: 2360 }` against `{ target: 2420, tripwire: 2400 }` |
| FR-MED22 | `scripts/test/m20-evidence.test.ts` (`FR-MED22:`) | `GRANTED` and the row rule for T11 (`ROWS`) | `0312ad1d` | `toEqual` on the planted window (the ag-ui usage test as T2's, and three T11 entries, under the new row): `[]` against four problems "… cites decisions, 10 Dec, "Maintainer: M20 core size, …", not "Maintainer: M20 approved""; then, with the rows written and the grant's task check stubbed, `toEqual` on the refused plants: the problem "FR-MED22 lets M20 T2 change it under "Maintainer: M20 core size, …", not M20 T3" missing, since a suite-held file with its `AMENDED` rows was allowed to any task |

## T11 (`lugos-5jr`): `provider-http` follows no redirect

No M20 criterion: T11 is a task the maintainer added to the window (decisions, 10 Dec,
"Maintainer: M20 core size, the ag-ui usage test and T11 (`lugos-5jr`)"). Its first test,
`typescript/packages/provider-http/test/endpoints/redirects.test.ts`, gives the provider a
`fetch` that answers every request with a 307 to another origin as the platform's `fetch` does
for the request's redirect mode (`error` rejects, `manual` returns the 3xx, `follow` sends the
request again to the target, which it records). It ran with `bun test` in the pinned Bun image at
`72ed6e32`, before `post` set a redirect mode, and each of its five cases (chat, Open Responses
and Messages model calls, which stream; embedding and transcription, which do not) failed on its
first assertion: `toEqual` of the requests that reached the other origin, `[]` against one request
to `https://elsewhere.example.invalid/v1/<path>` with `redirect: "follow"` and
`authorization: "Bearer test-key"`. With `redirect: 'error'` passed to every request, the five
cases pass: no request leaves the base URL's origin and each model call fails with a
`ProviderError` `provider_error` of status 0, as a network error does.

## Core (T2)

Run input parts, their syntax and URL rules, tool content, conversations, resume and the
input-token bound with media (ADR 0025 §1 to §9). Each test was run with `bun test <file>` in the
pinned Bun image against the base, with `toolContent` (returning `{ content, output }`, unbranded),
`isToolContent` (`false`) and `MEDIA_TOKENS` (`0`) as stubs, so that each failed on its assertion.

FR-MED1, FR-MED9, FR-MED10 and FR-MED14 were first written in a new file,
`packages/core/test/acceptance/media.test.ts`, and observed red there. A new core acceptance file
breaks `scripts/test/conformance/events.test.ts` (FR-LANG5 counts 26 core acceptance files, each
with an event fixture the ports replay), which FR-MED22 does not let M20 change, so the four tests
moved unchanged into the existing acceptance files below (decisions, 10 Dec, "(agent) M20 T2"),
and were observed red again there, with the same stubs and `inputParts` wrapping any input in one
text part as `run` did at the base, each on the assertion its row names.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED1 | `packages/core/test/acceptance/text-run.test.ts` (`FR-MED1:`) | a run input of parts: `run` wrapped any input in one text part | `3a280f69` | `toEqual` on the second request's messages: a user message whose one text part holds the parts array, against the parts in order |
| FR-MED2 | `packages/core/test/unit/media-input.test.ts` (`FR-MED2:`) | the media-type rules of `partsProblem` | `3a280f69` | `toBeInstanceOf(LugosConfigError)` on the `image/svg+xml` image part: `undefined`, the run went on |
| FR-MED3 | `packages/core/test/unit/media-input.test.ts` (`FR-MED3:`) | the base64 rule | `3a280f69` | `toBeInstanceOf(LugosConfigError)` on `data: ''`: `undefined` |
| FR-MED4 | `packages/core/test/unit/media-input.test.ts` (`FR-MED4:`) | the URL, userinfo, data-or-url, empty-list and filename rules | `3a280f69` | `toBeInstanceOf(LugosConfigError)` on the `http:` URL: `undefined` |
| FR-MED9 | `packages/core/test/acceptance/answers-and-tool-errors.test.ts` (`FR-MED9:`) | `toolContent`'s brand, the `content` kind and the `attached` outcome (stubs) | `3a280f69` | `toEqual` on the first `tool.result`: `kind: 'value'` with `output: { content, output }`, against `kind: 'content'` |
| FR-MED10 | `packages/core/test/acceptance/conversation.test.ts` (`FR-MED10:`) | an exchange input of parts in `withHistory` | `3a280f69` | `toEqual` on the second run's request: the history's user message a text part holding the parts array, against the parts |
| FR-MED14 | `packages/core/test/acceptance/interrupt-resume.test.ts` (`FR-MED14:`) | a run input of parts kept through interrupt and resume | `3a280f69` | `toBe` on the JSON of the resumed request's user content: one text part holding the parts, against the parts |
| FR-MED18 | `packages/core/test/unit/media-input.test.ts` (`FR-MED18:`) | `MEDIA_TOKENS` (stub `0`) and the media rule of `requestByteLength` and of the incremental count | `3a280f69` | `toBe(2000)` on `MEDIA_TOKENS`: `0` |

## Maintainer's wire-keys grant (10 Dec)

The row "Maintainer: M20 T2 may add `content` to the wire keys of `ToolResult` (FR-LANG4)": the
one gate test T2 may change outside FR-MED22's first list. The cases were added to the existing
test and run with `bun test scripts/test/m20-evidence.test.ts` in the pinned Bun image, with the
decisions row already written and before `GRANTED` named the file.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED22 | `scripts/test/m20-evidence.test.ts` (`FR-MED22:`) | the `GRANTED` entry of `scripts/test/conformance/wire-keys.test.ts` | `a74cf380` | `toEqual` on the planted window (the wire-keys test as T2's entry under the new row): `[]` against two problems, "… cites decisions, 10 Dec, "Maintainer: M20 T2 may add `content` …", not "Maintainer: M20 approved"" and "… outside the files FR-MED22 lets M20 change" |

## Compatibility (T5)

The two media records, the corpus and the readers that predate the port wave (ADR 0025 §8). The
media generator, `scripts/conformance/media.ts`, was first written as a stub whose two cases held
no media (a text input; `snap` returning a plain value) and wired into `fixtures.ts`, so that
`conformance/fixtures/media/` existed and each test failed on its assertion, not on a missing file.
`media.test.ts` ran with `bun test` in the pinned Bun image, `m20-python.check.ts` in the uv 3.11
image and `m20-rust.check.ts` in the Rust 1.85.1 image, as `py-check` and `rs-check` run them.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED14 | `scripts/test/conformance/media.test.ts` (`FR-MED14:`) | the media cases of `media.ts` (the stub records held no image and no tool content) | `b28748ca` | `toBe` on the canonical content of `user-image.json`'s user message: `[{"text":"Publish this chart.","type":"text"}]` against the text part and the 1×1 PNG |
| FR-MED15 | `scripts/test/conformance/media.test.ts` (`FR-MED15:`) | `corpusChanges` of the test as a stub (`[]`) | `b28748ca` | `toEqual` on the planted copy whose Python 0.1.0 `approval-approved` record changed: `[]` against the one problem "… differs from M20's base b4e3018d" |
| FR-MED16 | `scripts/test/m20-python.check.ts` (`FR-MED16:`) | the media records (stub records above) | `b28748ca` | `toBeUndefined` on the outcome of `run_record_from_json` over `user-image.json`: `read: true`, the old reader accepted the stub record |
| FR-MED16 | `scripts/test/m20-rust.check.ts` (`FR-MED16:`) | the media records (stub records above) | `b28748ca` | `toEqual` on the reader crate's lines: `user-image.json read`, `tool-content.json read` against two errors |

With the media cases written, the four pass: Python raises `LugosError` `wire_invalid`,
"state.messages[0].content[1].type must be text" for the user image and
"state.toolResults[0].kind must be one of value, error, denied" for tool content (with the prefix
`record.` through `run_record_from_json`); Rust's `serde_json` returns "unknown variant `image`"
and "unknown variant `content`". The documents' sentences (no criterion; the test "docs/compatibility.md,
as the generator writes it, and docs/versioning.md say …" in `media.test.ts`) failed first on
`toContain` of the new bullet against the matrix the generator wrote at `b28748ca`.
## Provider mappings (T3)

The three wire formats' mappings of image and file parts and of tool content, and Chat
Completions' `mapping_unsupported` refusal (ADR 0025 §1 to §4). The tests are new, in
`packages/provider-http/test/acceptance/media.test.ts`, run with `bun test <file>` in the pinned
Bun image at the base. There, T2's interim `partText` threw `LugosConfigError` for any media part,
so FR-MED5, FR-MED7, FR-MED8 and FR-MED17 failed on that throw, not on an assertion; they were run
again with `partText` as a stub returning `''`, and each failed on the assertion its row names.
FR-MED6 failed on its assertion at the base itself, unstubbed and stubbed alike.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED5 | `packages/provider-http/test/acceptance/media.test.ts` (`FR-MED5:`) | the Chat Completions mapping of image and file parts (`partText` stubbed to `''`) | `b28748ca` | `toEqual` on the bodies' `messages`: the text-and-PNG message as two text parts, the second empty, against a text part and an `image_url` whose `url` is the data URL |
| FR-MED6 | `packages/provider-http/test/acceptance/media.test.ts` (`FR-MED6:`) | `mapping_unsupported` and the refusal before the request | `b28748ca` | `toEqual` on the requests the recording `fetch` saw for the tool-content exchange: one request whose `tool` message held the output `{"months":12}` alone, against none |
| FR-MED7 | `packages/provider-http/test/acceptance/media.test.ts` (`FR-MED7:`) | the Open Responses mapping of image and file parts and of tool content (`partText` stubbed to `''`) | `b28748ca` | `toEqual` on the bodies' `input`: the text-and-PNG message as two `input_text` items, the second empty, against `input_text` and `input_image` |
| FR-MED8 | `packages/provider-http/test/acceptance/media.test.ts` (`FR-MED8:`) | the Messages mapping of image and document blocks and of tool content (`partText` stubbed to `''`) | `b28748ca` | `toEqual` on the bodies' `messages`: the text-and-PNG message as two text blocks, the second empty, against a text block and an `image` block with a `base64` source |
| FR-MED17 | `packages/provider-http/test/acceptance/media.test.ts` (`FR-MED17:`) | the URL forms of the three mappings (`partText` stubbed to `''`) | `b28748ca` | `toContain` on the Chat Completions body: no `"https://example.test/chart.png?sig=x"` in it |

`scripts/test/size.test.ts` was changed first to expect `'provider-http': 1750` (ADR 0025 §11)
and failed on its `toEqual` of `SIZE_TARGETS` (`1650` received) before `scripts/lib/size.ts`
moved; that is a target, not a criterion of M20 (FR-MED21 is T7's).
## T4 (`lugos-8b2.4`): otel, context, evals, governance, tools, testing

Telemetry, redaction, compaction, cases and judges, sealed stores, `defineTool` and the
conversation store contract with media parts (ADR 0025 §4, §5, §7 and §9). Each test is in a new
file, so that no M12 to M14 suite and no count of FR-LANG5 changes, and was run with `bun test
<file>` in the pinned Bun image at the base, with the T2 interim code in place (the shims of
`caseFromRun` and `encrypted`, `redactMessages` passing tool content's text through), so that
each failed on its assertion. For FR-MED13's unit test, T2's shim threw `LugosConfigError` before
the assertion, so the shim was stubbed to drop media parts (`return ''`) and the test run again.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED9 | `packages/tools/test/unit/tool-content.test.ts` (`FR-MED9:`) | `defineTool` recognising tool content: its output schema validated the whole `toolContent` value | `b28748ca` | `toEqual` on the valid output's result: `kind: 'error'` with `output_invalid` against `kind: 'content'` with the trimmed output and the parts |
| FR-MED10 | `packages/governance/test/acceptance/media-encrypted.test.ts` (`FR-MED10:`) | sealing an input of parts and an `attached` outcome in `encrypted` (T2's refusals) | `b28748ca` | `toMatchObject` on the run's last event: `run.error` `run_store_failed` "encrypted seals no tool content yet" against `run.finished` with `end` (with a `read` tool, not journaled, `conversation_failed` "encrypted seals no input of parts yet") |
| FR-MED10 | `packages/testing/test/contracts/conversation-parts.test.ts` (`FR-MED10:`) | an exchange with an input of parts in the contract's case of whole exchanges | `b28748ca` | `toEqual` on the cases the text-only store fails: `[]` against `['load: returns the exchanges whole, in append order']` |
| FR-MED11 | `packages/otel/test/acceptance/media.test.ts` (`FR-MED11:`) | media parts of the input as `blob` parts | `b28748ca` | `toEqual` on `gen_ai.input.messages`: one text part holding the JSON of the parts, base64 and URL included, against a text part and three `blob` parts |
| FR-MED12 | `packages/context/test/unit/media-redaction.test.ts` (`FR-MED12:`) | redaction of the text parts of tool content | `b28748ca` | `toEqual` on `redactMessages`: the tool content text `Scan of K-7731.` against `Scan of [id].` |
| FR-MED12 | `packages/context/test/acceptance/media-compaction.test.ts` (`FR-MED12:`) | `requestBytes` counting media parts as `mediaTokens`, and `compaction`'s `mediaTokens` option | `b28748ca` | `toBe` on the first trigger's `requestBytes`: `30381` (the base64 length counted) against `4371` |
| FR-MED13 | `packages/evals/test/unit/media-cases.test.ts` (`FR-MED13:`) | `caseFromRun` keeping the parts of an input with media | `b28748ca` | `toEqual` on the case input of the record with an image and a PDF: `'Is this invoice paid?'` against the parts |
| FR-MED13 | `packages/evals/test/acceptance/media-judge.test.ts` (`FR-MED13:`) | the judge's text rendering of an input of parts | `b28748ca` | `toContain('Is this invoice paid?')` on the judge model's user message: it held no input, only the output and the expected output |

FR-MED19 (`compaction`'s `mediaTokens`): the usage test
`packages/context/test/usage/compact-a-run-that-holds-images.test.ts`, which carries no criterion
ID, failed at the same base on `toBeLessThan` of the first `requestBytes`: `40282` against
`< 2000`.

## T7 (`lugos-8b2.7`): FR-MED19 and the exit

FR-MED19 asks that each new export and member of M20 be used by a usage test. T2, T3 and T4
wrote those usage tests (`core/test/usage/send-an-image-or-a-pdf-to-a-model.test.ts`,
`return-an-image-from-a-tool.test.ts`, `provider-http/test/usage/send-a-tool-image-through-a-chat-endpoint.test.ts`,
`context/test/usage/compact-a-run-that-holds-images.test.ts`), but a usage test carries no
criterion ID, so no test claimed FR-MED19 and `check-criteria` listed it as missing. As M12 to
M14 did for their "every new export is used by a usage test" criteria (FR-RES30, FR-CTX27,
FR-GOV30), the evidence test gains an `FR-MED19:` test that reads `check-usage`'s coverage: each
new export of `@lugos/core` is used, not only excluded, by a usage test, and each new member (the
`content` kind, the `attached` outcome, `mapping_unsupported`, `budget.mediaTokens`,
`compaction`'s `mediaTokens`, `requestByteLength`'s options and its documentation) is shown by a
usage test that imports its package and named in its API snapshot. It ran with `bun test` in the
pinned Bun image at the base, after `bun scripts/build.ts`, and failed on its first assertion: no
usage test showed the `attached` outcome. The usage test `return-an-image-from-a-tool.test.ts`
then gained a case, a durable run whose write tool returns tool content and whose journal settles
the tool call as `attached` with the output and the parts, and the test passed.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED19 | `scripts/test/m20-evidence.test.ts` (`FR-MED19:`) | a usage test showing the `attached` outcome | `255c0f5c` | `toEqual` on the usage problems: `["the attached outcome: no usage test importing @lugos/core toolContent shows it (/type: 'attached'/)"]` against `[]` |

## Checked in T7

On 2026-12-10, T7 checked every row above with `scripts/test/m20-evidence.test.ts` (FR-MED20)
with M20 in exit: each row names a criterion of M20, a first test that exists and carries the
criterion's ID, the commit its task started from and its first failing assertion, and every one
of the 23 criteria has a row (33 rows in all; FR-MED9, FR-MED10, FR-MED12, FR-MED13, FR-MED14, FR-MED16,
FR-MED21 and FR-MED22 have more than one). The green of each row is `scripts/ci-local.sh all` on
the commit that holds this section (exit 0), with `check-criteria` reporting M20 23 of 23
covered, and the sizes of FR-MED21 at exit: core 2,390 (tripwire 2,400, target 2,420),
`provider-http` 1,653 (1,720 / 1,750), `otel` 668 (685 / 700), `testing` 2,331 (2,348 / 2,350),
every other package within its unchanged target (`context` 189 / 350, `evals` 1,441 / 1,500,
`governance` 1,056 / 1,100, `tools` 504 / 600, `ag-ui` 594 / 600, `a2ui` 400 / 400).

### Test-first slips

The rows above record each criterion's first red. Some tests were written after the code they
cover, or claim no criterion; the section intros above say so, and they are gathered here. The
rows are not rewritten:

- **T2 to T4, usage tests:** the usage tests of the new exports carry no criterion ID, so
  FR-MED19 had no first test until T7; only the one of `compaction`'s `mediaTokens` was recorded
  red (T4's section). FR-MED19's red above is T7's, against a tree in which every other new export
  and member was already shown.
- **T2:** FR-MED1, FR-MED9, FR-MED10 and FR-MED14 were first observed red in a new file, then
  moved into existing acceptance files and observed red again there (T2's section).
- **T3 and T4:** some first runs failed on a throw of T2's interim code, not on an assertion;
  each was stubbed and run again until it failed on its assertion (their sections).

## T8 fixes (`lugos-8b2.8`)

The independent judgment of M20 (T8) found that no test showed the core counting tool content's
media parts as `mediaTokens` in its running input count (`withMessage`, ADR 0025 §9's "same
rule"): with `withMessage` counting the message's full JSON length, base64 included, the core,
context and provider-http suites still passed. `core/test/unit/media-input.test.ts` gains a second
`FR-MED18:` test (a unit file, so that FR-LANG5's count of acceptance files does not change): a
tool returns tool content with an inline 1 MB PNG under `maxInputTokens` 5,000 and `mediaTokens`
300; the second model call is made, and its bound is `requestByteLength(request, { mediaTokens:
300 })`, exactly the tokens left passing and one fewer stopping with `budget`. The code was
already right, so its red is the judge's mutation: `withMessage` made to count
`JSON.stringify(message)`'s byte length, the test run with `bun test` in the pinned Bun image
after `bun scripts/build.ts`, then the code restored and the test passing. This adds a 34th row
to the 33 checked in T7.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-MED18 | `packages/core/test/unit/media-input.test.ts` (`FR-MED18:`, tool content) | a test of the media rule in the core's count of tool content (mutation: `withMessage` counts the full JSON length) | `e2070485` | `toHaveLength(2)` on the model requests under `maxInputTokens` 5,000: length `1` |
