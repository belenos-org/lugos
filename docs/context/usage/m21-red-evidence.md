# M21 — first tests observed red (FR-PMD18)

Each criterion's first test is written before the code it drives, and run while that code does
not exist yet or is a stub returning an empty value (or, for a refusal that already holds, a
mutant that accepts it), so that it fails on its own assertion. Each row is written before the
code. `scripts/test/m21-evidence.test.ts` (`FR-PMD18:`) checks that each row names a criterion of
M21 in one of its languages (`gates` for a gate test under `scripts/test/`, `typescript` for a
reference test, `python` and `rust` for a port's test), a first test that exists and carries the
criterion's ID, its base commit and its first failing assertion; once M21 is in exit, it also
checks that every criterion has a row in each of its languages. A criterion whose first red came
in two tasks may have one row per task.

## Gates (T1, `lugos-8op.2`)

The window, the bounded freezes, the sizes and this record's reader (ADR 0026 §7 and §11). The gate
tests run with `bun test <file>` in the pinned Bun image; the base is the commit the task started
from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD0 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD0:`) | `windowProblems`, `m20Problems`, `againProblems`, `frozenProblems` and `movedProblems` of the test as stubs (`[]`) | `b9faf5f1` | `toEqual` on the planted window (an M21 entry under an agent's row, one on `pin-window.test.ts`, an M22 and an M19 entry): `[]` against the four problems naming each file and rule |
| FR-PMD1 | gates | `scripts/test/m20-evidence.test.ts` (`FR-PMD1:`) | FR-MED0 as M20 left it: `windowProblems` without the later-milestone rule, `baseProblems` without the row and the release directories, `pinProblems` as a stub (`[]`) | `b9faf5f1` | `toEqual` on the planted window (an `M21 T1` entry under "Maintainer: M21 approved", an `M22 T1` entry): `[]` expected, got `changed by M21 T1 (lugos-8op.2), not an M20 task` and `changed by M22 T1, not an M20 task`; before the split into its own test, the same rule failed FR-MED0 on the real window's three M21 T1 entries |
| FR-PMD1 | gates | `scripts/test/conformance/media.test.ts` (`FR-PMD1:`) | FR-MED15's corpus rule as M20 left it (every new file a problem, no check that each base record is read) | `b9faf5f1` | `toEqual` on the planted corpus with the new release directory `python-0.2.0/` and its record read: `[]` expected, got `conformance/corpus/python-0.2.0/release.json: new since M20's base b4e3018d` and the same for its `record.json` |
| FR-PMD16 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD16:`) | the targets of ADR 0026 §11 in `scripts/lib/size-languages.ts`; then, with them written, `sizeProblems` of the test as a stub (`[]`) | `b9faf5f1` | `toEqual` on `SIZE_TARGETS_PY`: `core: 3400` against `3600`; then `toEqual` on the planted sizes: `[]` against Python core above 3,550, Rust context above 460, a crate with no tripwire and `ag-ui` above its target |
| FR-PMD17 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD17:`) | `usageProblems` of the test as a stub (`[]`) | `b9faf5f1` | `toEqual` on the planted usage rows: `[]` against `python/core: tool_content is used by no usage test` and `lugos-core: RunInput is used by no usage test` |
| FR-PMD18 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD18:`) | this record, and `recordRows` and `recordProblems` of the test as stubs (`[]`) | `b9faf5f1` | `toBe` on the record's existence: `false` against `true` |
| FR-PMD21 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD21:`) | `documentProblems` of the test as a stub (`[]`) | `b9faf5f1` | `toEqual` on the documents as M21's base has them: `[]` against the seven problems naming the README's status line and install section, `python/AGENTS.md` and the matrix's media bullet |

The three pinned size tests (`size-languages.test.ts`, `size-rust.test.ts`,
`parity-wave3.test.ts`) were observed red on their old literals once `size-languages.ts` held the
targets of Q2 (Python core 3,400 against 3,600; Rust core 3,950 and context 480 against 4,200 and
500), then amended through the window under "Maintainer: M21 approved".

## The Python documents (T3, `lugos-19v`)

FR-PMD21's README half. The test reads the tree only once M21 is in exit, so its tree check was
run with that condition removed in an uncommitted copy of the test (`bun test
./scripts/test/m21-evidence.test.ts -t FR-PMD21` in the pinned Bun image), then restored.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD21 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD21:`) | the PyPI status in `python/README.md` (status line and install section) and in `python/AGENTS.md` | `2e3cb59b` | `toEqual` on the tree's documents: `[]` against the seven problems of the base (the README's status line and install section, `python/AGENTS.md`, the matrix's media bullet); with the two files written, only the matrix's media bullet remains, which is T13's |
## Reference redirects (T12a, `lugos-8op.4`)

The reference half of FR-PMD20 (ADR 0026 §10, Q4 (a)), through the window under "Maintainer: M21
approved". Run with `bun scripts/build.ts && bun test typescript/packages/provider-http` in the
pinned Bun image.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD20 | typescript | `typescript/packages/provider-http/test/endpoints/redirects.test.ts` (`FR-PMD20:`) | `http.ts` as M20 T11 left it: `redirect: 'error'`, so the fake fetch rejects as the platform does and the status-0 failure is retried | `2e3cb59b` | `toBe` on the number of requests sent, in all 55 cases (five endpoints × 301, 302, 303, 307, 308 × an empty or a rate-limit body, and the opaque redirect): expected `1`, received `2` |

## Fixtures (T2, `lugos-8op.3`)

The reference's media fixtures of the port wave (ADR 0026 §3 to §6), written by
`mediaPortFixtures` of `scripts/conformance/media.ts` and checked by
`scripts/test/conformance/media-ports.test.ts`, run with `bun test <file>` in the pinned Bun
image. The test was written first, against `mediaPortFixtures` as a stub returning an empty map.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD7 | gates | `scripts/test/conformance/media-ports.test.ts` (`FR-PMD7:`) | `mediaPortFixtures` as a stub (an empty map) and no `conformance/fixtures/media/runs/` | `2e3cb59b` | `toBeDefined` on the generated `runs/user-image/resume.json`: `undefined` |

Its other tests carry no criterion ID (each fixture is the oracle of a port criterion whose first
red is the port's, FR-PMD3, FR-PMD5, FR-PMD6, FR-PMD8 to FR-PMD10, FR-PMD12 and FR-PMD23); each
failed first against the same stub:

| Fixture test | First failing assertion |
|---|---|
| the file list | `toEqual` on the generated paths: `[]` against the eight files and the two `runs/` folders |
| `parts.json`, `requests.json`, `budget.json`, `wire.json`, `spans.json`, `context.json`, `sealed.json`, `cache-keys.json` | `toBeDefined` on the generated file: `undefined` |

## No `null` run result in AG-UI (T11, `lugos-7hl`)

FR-PMD19 (ADR 0026 §8), the reference's files through the window under "Maintainer: M21
approved". The reference test ran with `bun scripts/build.ts && bun test
./typescript/packages/ag-ui/test/unit/run-finished-result.test.ts` in the pinned Bun image, the
Python one with `python -m unittest tests.unit.test_run_finished_result` from `python/ag-ui` in
the uv 3.11 image.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD19 | typescript | `typescript/packages/ag-ui/test/unit/run-finished-result.test.ts` (`FR-PMD19:`) | `mapping.ts` writing `result: event.output` unless the output is `undefined` | `1a83b463` | `toBe` on `EventSchemas.safeParse(finished).success` (`@ag-ui/core`, which refuses a `null` `result`) for the run whose output is `null`: expected `true`, received `false` |
| FR-PMD19 | python | `python/ag-ui/tests/unit/test_run_finished_result.py` (`FR-PMD19:`) | `mapping.py` writing `result=event.output`, so `None` was written `null` | `1a83b463` | `assertEqual` on the properties `conformance/ag-ui/schema.json` declares never `null` that the written RUN_FINISHED holds as `null`, for output `None`: `(None, ['result'])` against `(None, [])` |

The official case `run_finished_with_explicit_optional_nulls` of `null-omission.json` was added
first to the expected list of `test_agui_fixtures.py`'s `test_null_omission`, which failed on
`assertEqual` over the applied cases (the case missing: its unmodelled `rawEvent: null` raised
`KeyError`); the test's builder then treats a key given `null` as unset where lugos does not
model it or tells its absence (`UNSET`) from `null`. That half is test-side: the case passes on
the writer as it was, since `agui_events`, not the writer, is where a `null` output becomes an
unset `result`.

## Evals fixture (T2b, `lugos-8op.15`)

`conformance/fixtures/media/evals.json`, written by `mediaPortFixtures` through
`scripts/conformance/media/evals.ts`: the cases, judge prompts and passages of FR-MED13 that ADR
0026 §5 names as oracles, for FR-PMD11, whose first red is the ports'. The test was written first,
against `mediaPortFixtures` as T2 left it (no `evals.json`), and run with `bun test <file>` in the
pinned Bun image from base `0088fa42`:

| Fixture test | First failing assertion |
|---|---|
| the file list | `toEqual` on the generated paths: the nine files expected, `evals.json` missing |
| `evals.json` | `toBeDefined` on the generated file: `undefined` |

## Rust core (T7, `lugos-8op.8`)

FR-PMD2 to FR-PMD6 and FR-PMD14's Rust half (ADR 0026 §2 to §4). The Rust tests ran with `cargo
test -p lugos-core --test <file>` in the Rust 1.85.1 image, the check with `bun test
./scripts/test/m20-rust.check.ts` there too. Each test was written against the new public types
with their code as stubs: `parts_problem` returning `None`, `message_length` the plain JSON byte
length, the reader of a media part with no source check, no end-tool rule, and `RunInput::parts`
keeping the text parts only. The refusals that already held were observed red against a mutant.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD2 | rust | `rust/core/tests/acceptance_media.rs` (`FR-PMD2:`) | `RunInput::parts` as a stub keeping the text parts only | `0088fa42` | `assert_eq!` on the second request's messages: the system message and a user message holding only "What do these show?", against the five parts in order |
| FR-PMD3 | rust | `rust/core/tests/conformance_media_parts.rs` (`FR-PMD3:`) | `parts_problem` as a stub (`None`) | `0088fa42` | `assert_eq!` on the case "an image image/svg+xml": `{"accepted": true}` against the reference's `LugosConfigError` "run input part 1: an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not image/svg+xml" |
| FR-PMD4 | rust | `rust/core/tests/acceptance_tool_content.rs` (`FR-PMD4:`) | `parts_problem` as a stub (`None`) and no end-tool rule in `settle` | `0088fa42` | `assert_eq!` on the kind of the `link` tool's result (a part with a url): `Content` against `Error` |
| FR-PMD5 | rust | `rust/core/tests/unit_media_budget.rs` (`FR-PMD5:`) | `message_length` as a stub: the JSON byte length, media `data` included and no `media_tokens` | `0088fa42` | `assert_eq!` on `request_byte_length` of "request 1 of the lengths run": `1003` against the reference's `8635` |
| FR-PMD6 | rust | `rust/core/tests/conformance_media_wire.rs` (`FR-PMD6:`) | the reader of a media part without its check of `data` and `url` | `0088fa42` | `expect_err` on the planted "a part with both data and url": it read; then, the check written, against a mutant whose `UserPart` and `ToolResultKind` take any other tag (`#[serde(other)]`), `expect_err` on "a part of type audio": it read as `{"type": "other"}` |
| FR-PMD14 | rust | `scripts/test/m20-rust.check.ts` (`FR-PMD14:`) | the media parts, the content kind and the attached outcome in `rust/core`: the check rewritten, its reader planted on `rust/core` at the base | `0088fa42` | `toEqual` on the reader's verdicts: `user-image.json error` and `tool-content.json error` against `read` for both |

The amended `FR-MED16:` test of the same check (the records derived with a part type `audio` and a
tool result kind `x`) passed at the base, whose reader already refused them, and was observed red
against the mutant above: `toEqual` on the verdicts, `audio.json read` and `kind.json read` against
`error` for both. The M20 entries of the core (`media-input.test.ts`, the four acceptance entries
and the two usage tests) are ported under `Ports: none` with their titles (ADR 0026 §7); they
passed once the code above was written.

## Python core (T4, `lugos-8op.5`)

The core half of the Python port (ADR 0026 §1 to §4). The tests were written first; then the part
types, `tool_content` and the `Attached` outcome were written with the behaviour stubbed: `parts_problem`
returning `None`, `input_parts` giving no part for a list, `message_length` ignoring media, the
read check of `exactly_one` off and the loop's tool-content branch off. Each module ran with
`python -m unittest` in the uv 3.11 image (`python/core`), the check with `bun test
./scripts/test/m20-python.check.ts` there; the stubs were then replaced by the code.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD2 | python | `python/core/tests/acceptance/test_media_run.py` (`FR-PMD2:`) | `input_parts` as a stub giving no part for a list of parts | `0088fa42` | `assertEqual` on the second request's messages: `UserMessage(content=())` against the five parts in order |
| FR-PMD3 | python | `python/core/tests/conformance/test_media_parts.py` (`FR-PMD3:`) | `parts_problem` as a stub (`None`) | `0088fa42` | `assertEqual` on the verdict, in each refused case of `parts.json`: `{'accepted': True}` against the reference's `LugosConfigError` message (`an image image/svg+xml` first), and against the `tool_failed` text for tool content |
| FR-PMD4 | python | `python/core/tests/acceptance/test_tool_content.py` (`FR-PMD4:`) | the loop's tool-content branch, off | `0088fa42` | `assertEqual` on the first result: kind `error` (`tool_failed`, the value JSON cannot carry) against kind `content` with its output and parts |
| FR-PMD5 | python | `python/core/tests/unit/test_media_budget.py` (`FR-PMD5:`) | `message_length` as a stub counting the base64 bytes and no `media_tokens` | `0088fa42` | `assertEqual` on `request_byte_length` of the first request of `budget.json`: `1003` against `8635`; in the runs, the lengths `[185, 398]` against `[2264, 2477]` and 2 model calls against 1 and 0 |
| FR-PMD6 | python | `python/core/tests/conformance/test_media_wire.py` (`FR-PMD6:`) | the read check of `exactly_one`, off | `0088fa42` | `assertRaises(LugosError)` on the planted parts with both and with neither of `data` and `url`: not raised; the round trips of tool content also failed, the parts of `ToolResult.content` written without their `type`, a defect the generic writer then fixed (a tuple inside a union) |
| FR-PMD14 | python | `scripts/test/m20-python.check.ts` (`FR-PMD14:`) | the reader as M20 left it | `0088fa42` | `toEqual` on the two records read: `wire_invalid` `state.messages[0].content[1].type must be text` and `record.state.toolResults[0].kind must be one of value, error, denied` against `read` and `kept` |

FR-MED16, amended (ADR 0026 §7), already held with the code above: its red was observed against
a mutant `json.py` whose literal and union readers return the value they cannot read. Both tests
of the check failed on `toBeUndefined` for `read` of the derived records (`Received: true`); with
`json.py` restored both pass.

## Rust provider (T8, `lugos-8op.9`)

FR-PMD8's Rust half (ADR 0026 §4). The tests ran with `cargo test -p lugos-provider-http --test
<file>` in the Rust 1.85.1 image. Each was written against the provider as T7 left it, whose three
mappings sent the text parts of a user message and a tool result's `output` only, so a media part
was dropped and nothing was refused; `ProviderErrorCode::MappingUnsupported` was added first, as a
variant nothing produced, so that the usage test compiled.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD8 | rust | `rust/provider-http/tests/conformance_media_requests.rs` (`FR-PMD8:`) | the media parts and tool content in the three mappings, and the Chat refusals | `efea8604` | `assert_eq!` on the requests sent for the call `chat "text and an inline PNG"`: a body whose user message is the string "Describe the chart.", against the reference's text part and `image_url` part with the PNG's data URL |

The M20 entries of the provider were ported under `Ports: none` with their titles (ADR 0026 §7)
and failed first against the same base: `acceptance_media.rs`, FR-MED5, FR-MED7 and FR-MED8 on
`assert_eq!` over the bodies (the media parts missing), FR-MED6 on `transport.requests().is_empty()`
(the tool exchange was sent), FR-MED17 on the URL's presence in the body sent;
`usage_send_a_tool_image_through_a_chat_endpoint.rs` on `assert_eq!` over the number of bodies
the endpoint received, `2` against `1`. All passed once the code was written.

## Python provider-http (T5, `lugos-8op.6`)

The three mappings of the Python port (ADR 0026 §4). The test was written first and run with
`python -m unittest` in the uv 3.11 image (`python/provider-http`) against the provider as T4 left
it: each mapping refusing a media part of a user message with the interim `LugosConfigError`
(`part_text`), tool content reaching every format as its `output` alone, and the body built when
`stream()` is called. The mappings, the `mapping_unsupported` code and the body built inside the
stream were then written.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD8 | python | `python/provider-http/tests/conformance/test_media_requests.py` (`FR-PMD8:`) | the media mappings, tool content and `mapping_unsupported` in the three formats (T4's interim `part_text`) | `2b79e3a0` | `assertEqual` on the canonical requests sent for "tool content with an image and a PDF": in Chat one request (the output as text) against none; in Responses `output` `"{\"months\":12}"` against the array with the text first; in Messages `content` the same string against the blocks; in the Chat run two requests against the reference's one; the user-media calls of the three formats raised the interim `LugosConfigError` ("this provider maps no image part yet", "… file part yet") |

## Rust packages (T9, `lugos-8op.10`)

FR-PMD4's tools half, FR-PMD9 to FR-PMD13 and FR-PMD23 in `rust/otel`, `rust/context`,
`rust/evals`, `rust/governance`, `rust/tools`, `rust/testing` and `rust/models` (ADR 0026 §5). The
Rust tests ran with `cargo test -p <crate> --test <file>` in the Rust 1.85.1 image. Each test was
written against the new public types with their code as stubs (named below); where the behaviour
already held at the base, the red was observed against a mutant, as the specification's test
approach allows. The interim refusals T7 left in `encrypted` and `case_from_run` were replaced by
stubs that store or read media without their rule, so that each test failed on its assertion
rather than on a refusal.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD4 | rust | `rust/tools/tests/unit_tool_content.rs` (`FR-PMD4:`) | `define_tool` as T7 left it: tool content returned unchecked and uncapped | `efea8604` | `assert_eq!` on the values the output check received: `[]` against `[{"shelf": " A1 "}]` |
| FR-PMD9 | rust | `rust/otel/tests/acceptance_media.rs` (`FR-PMD9:`) | the agent span's input message as a stub: the run input's text parts only, no blob part | `efea8604` | `assert_eq!` on the canonical spans of "content span": `gen_ai.input.messages` with the text part only, against the reference's text part and the three blobs `image/png`, `image/webp` and `application/pdf` |
| FR-PMD10 | rust | `rust/context/tests/acceptance_media.rs` (`FR-PMD10:`) | `CompactionOptions::media_tokens` as a field the trigger ignored (`request_bytes` the JSON length, base64 included), and `redact_messages` leaving the text parts of tool content as they were | `efea8604` | `assert_eq!` on the redacted messages: the tool content's text "Scan of K-7731." against the reference's "Scan of [id]." |
| FR-PMD11 | rust | `rust/evals/tests/acceptance_media.rs` (`FR-PMD11:`) | `case_input` as a stub keeping the text parts only, and the judge's `input_of` reading a string input only | `efea8604` | `assert_eq!` on the case "media input" (from events): the input "Is this invoice paid?" against the reference's four parts; with `case_input` written, `assert_eq!` on the requests of "score over parts": a material without `input` against the reference's `[image image/png]` rendering; then, against a mutant reading passages from every result but an error, `assert_eq!` on citationsInContext of "content result": `{"score":1}` against `{"score":0}` |
| FR-PMD12 | rust | `rust/governance/tests/acceptance_media.rs` (`FR-PMD12:`) | T7's refusals in `encrypted` replaced by a stub sealing an `attached` outcome's value only and storing an input of parts as it is | `efea8604` | `assert!` that the inner stores hold no forbidden text: the PNG's base64 was there in clear |
| FR-PMD13 | rust | `rust/testing/tests/unit_conversation_parts.rs` (`FR-PMD13:`) | the contract's case of whole exchanges without its exchange of parts (`store_contracts.rs` at the base) | `efea8604` | `expect_err` on the planted text-only store's case of whole exchanges: it passed |
| FR-PMD23 | rust | `rust/models/tests/conformance_media_cache_keys.rs` (`FR-PMD23:`) | nothing: the key is the SHA-256 of the core's request JSON, so it held at the base (ADR 0026 fact 3); observed red against a mutant `default_key` that drops the media parts of user messages before hashing | `efea8604` | `assert_eq!` on the key of "an inline image in the input": `c524ab2e…` against the reference's `d74b7370…` |

The M20 entries of these packages are ported under `Ports: none` with their titles (ADR 0026
§7): `unit_media_redaction.rs`, `acceptance_media_compaction.rs` and
`usage_compact_a_run_that_holds_images.rs` (context), `unit_media_cases.rs` and
`acceptance_media_judge.rs` (evals), `acceptance_media_encrypted.rs` (governance), the `FR-MED11:`
test of `acceptance_media.rs` (otel), the `FR-MED10:` test of `unit_conversation_parts.rs`
(testing) and the `FR-MED9:` test of `unit_tool_content.rs` (tools). Each failed first against the
same stubs, on its own assertion: the redacted tool content text; the trigger's `request_bytes`,
30,381 against the bound 4,371; the usage test's `sizes[0] < media_tokens + 1_000`; the case input
"Is this invoice paid?" against its parts; the judge material without "Is this invoice paid?" (then
citationsInContext `Some(1.0)` against `Some(0.0)` under the passages mutant); the PNG's base64 in
the inner stores; `gen_ai.input.messages` without blobs; the planted store's failing cases, `[]`
against the case of whole exchanges; the content result's output `{"shelf": "  B12  "}` against
`{"shelf": "B12"}`.

## Python packages (T6, `lugos-8op.7`)

The package half of the Python port (ADR 0026 §5, §6 and §9). Each test was written first and run
with `python -m unittest` in the uv 3.11 image, in its package; where the behaviour was missing it
failed on its assertion, where the code already held it (FR-PMD23, the `content` passages of
FR-PMD11) the red was observed against a mutant, then the code was restored. The governance code
was drafted before its test: its red was observed afterwards, against `seal_parts` and
`open_parts` stubbed to pass the parts through unchanged, and the stub then replaced.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD4 | python | `python/tools/tests/acceptance/test_tool_content.py` (`FR-PMD4:`) | `define_tool`'s `checked` validating tool content as a whole | `2b79e3a0` | `assertEqual` on the outputs the validator saw: `[]` against `[{'shelf': '  B12  '}]`; the port test's output `'  B12  '` against `'B12'` |
| FR-PMD9 | python | `python/otel/tests/acceptance/test_media_spans.py` (`FR-PMD9:`) | `_user_message` for parts, stubbed to one empty text part | `2b79e3a0` | `assertEqual` on the input messages' parts, in `spans.json`'s `content span` case: `[{'content': '', 'type': 'text'}]` against the two text parts and two blobs; the `content none` case passed |
| FR-PMD10 | python | `python/context/tests/acceptance/test_media_context.py` (`FR-PMD10:`) | the text parts of a tool result's `content` in `redact_messages`; media counting in `compaction`'s `request_bytes` | `2b79e3a0` | `assertEqual` on the redacted messages: `"Scan of K-7731."` against `"Scan of [id]."`; the compaction port's trigger bytes `30381` against `4371` (the base64 counted) |
| FR-PMD11 | python | `python/evals/tests/acceptance/test_media_evals.py` (`FR-PMD11:`) | `case_from_run` keeping parts; the judge's rendering of parts | `2b79e3a0` | `assertEqual` on `case_json` of `evals.json`'s `text input` case: parts `[Is it , paid?]` against `"Is it paid?"`; the judge port's `assertIn` of `Is this invoice paid?` in the prompt, not found; the record cases raised the interim `LugosConfigError`; with `content` passages held, a mutant keeping them gave `{'score': 1.0}` against `{'score': 0}` |
| FR-PMD12 | python | `python/governance/tests/acceptance/test_media_encrypted.py` (`FR-PMD12:`) | sealing of parts (stubbed after the fact, see above) | `2b79e3a0` | `assertEqual` on the opened canonical runs of `sealed.json`: the sealed envelope text against `"Page 1 of the order."`; the FR-MED10 port's `assertNotIn` of the PNG data in the inner store |
| FR-PMD13 | python | `python/testing/tests/contracts/test_conversation_parts.py` (`FR-PMD13:`) | a parts-input exchange in `conversation_store_contract` | `2b79e3a0` | `assertEqual` on the cases the planted `TextOnly` store fails: `[]` against `['load: returns the exchanges whole, in append order']` |
| FR-PMD23 | python | `python/models/tests/conformance/test_media_cache_keys.py` (`FR-PMD23:`) | nothing: core's `request_json` already writes the parts (T4) | `2b79e3a0` | passed at base; against a mutant `request_json` leaving media parts out, `assertEqual` on the keyed request texts failed in each of the three scenarios of `cache-keys.json` |

## Tool content in the Responses and Messages runs (`lugos-8op.16`)

`requests.json`'s runs, for FR-PMD8, whose first red is the ports'. Before this fix the run's stub
tool had an outcome for `call-1` only, the call id of the Chat cassette, while the Responses and
Messages `toolCall` replies call `call_1` and `toolu_1`: both runs ended their tool call with
`tool_failed` and never sent tool content. The assertion was added to `media-ports.test.ts` first
and run with `bun test <file>` in the pinned Bun image from base `bd6bf92f`, against the fixture
as T2 wrote it:

| Fixture test | First failing assertion |
|---|---|
| `requests.json` | `toBe` on the kind of the Responses run's `tool.result`: `"content"` expected, received `"error"` |

## Port redirects (T12, `lugos-n7x`)

The port half of FR-PMD20 (ADR 0026 §10, Q4 (a)): the reference's 50 non-browser cases (five
endpoints × 301, 302, 303, 307, 308 × an empty or a rate-limit body with `x-should-retry: true`),
`max_retries` 1, over a fake transport. The Python test ran with `python -m unittest
tests.endpoints.test_redirects` from `python/provider-http` in the uv 3.11 image, the Rust one
with `cargo test -p lugos-provider-http --test unit_redirects` in the 1.85.1 image. The
empty-body cases already held (a 3xx was not retryable by status), so they were observed red
against a mutant that makes 3xx statuses retryable (`is_retryable_status`, `status >= 300`),
then the mutant was removed before the code.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD20 | python | `python/provider-http/tests/endpoints/test_redirects.py` (`FR-PMD20:`) | the forced refusal of a 3xx in `_transport/http.py`'s `_attempt`: the rate-limit envelope made the 3xx `rate_limited`, retryable | `bd6bf92f` | `assertEqual` on the number of requests sent, in the 25 rate-limit cases: `2 != 1`; with the mutant, in all 50 |
| FR-PMD20 | rust | `rust/provider-http/tests/unit_redirects.rs` (`FR-PMD20:`) | the forced refusal of a 3xx in `transport/models.rs`'s `classify`: the rate-limit envelope made the 3xx `RateLimited`, retryable | `bd6bf92f` | `assert_eq!` on the number of requests sent, at its first case `Chat, 301, a rate-limit body`: left `2`, right `1`; with the mutant, at `Chat, 301, an empty body` |

## Interop (T10, `lugos-8op.11`)

FR-PMD7 and FR-PMD12's interop half (ADR 0026 §5 and §6, A5). The gate tests ran with `bun test
<file>` in the pinned Bun image, the Python tests with `python -m unittest` in the uv 3.11 image
(`python/testing`, `python/governance`), the Rust tests with `cargo test -p <crate> --test <file>`
in the Rust 1.85.1 image. `checkInteropMedia` was written first as a stub giving no problem; the
run writers' support read a text input only and had no `content` outcome. The two resuming tests
passed at the base, since the cores of T4 and T7 already resume the media records: their red was
observed against a mutant of each core that empties a tool result's `content` when the batch is
flushed (`_flush_results` of `transition.py`, `flush_results` of `transition.rs`), then the core
was restored.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD7 | gates | `scripts/test/conformance/interop-media.test.ts` (`FR-PMD7:`) | `checkInteropMedia` as a stub (no problem) and no media line in `interop.ts`'s main | `ace4a875` | `toEqual` on the Rust writer that wrote no media record: `{skipped: false, problems: []}` against the two cases missing; then the stale records, the corrupted records, `checkInterop`'s tree and the stage's second line |
| FR-PMD7 | python | `python/testing/tests/conformance/test_write_runs.py` (`FR-PMD7:`) | the run writer's parts input and `content` outcome (`tests/support/runs.py`) | `ace4a875` | `assertEqual` on the written `tool-content` record: a `kind: error` result ("no scripted value") against the `content` result with the PNG; `user-image` stopped on `as_str` of the parts input |
| FR-PMD7 | python | `python/testing/tests/conformance/test_media_runs.py` (`FR-PMD7:`) | nothing: the core of T4 resumes both records; red against the mutant above | `ace4a875` | `assertEqual` on `final-record.json` of `tool-content`: the tool result's `content` `[]` against the PNG (and `content: []` on `user-image`'s value result) |
| FR-PMD7 | rust | `rust/testing/tests/conformance_write_runs.rs` (`FR-PMD7:`) | the run writer's parts input and `content` outcome (`tests/support/runs.rs`) | `ace4a875` | `assert_eq!` on the written `tool-content` record: a `kind: error` result ("Error: no scripted value") against the `content` result with the PNG |
| FR-PMD7 | rust | `rust/testing/tests/conformance_media_runs.rs` (`FR-PMD7:`) | nothing: the core of T7 resumes both records; red against the mutant above | `ace4a875` | `assert_eq!` on `final-record.json` of `tool-content`: the tool result's `content` `[]` against the PNG |

FR-PMD12's interop half has no row of its own: its languages are Python and Rust, whose rows are
T6's and T9's. Its gate test, `scripts/test/interop-sealed-media.test.ts` (`FR-PMD12:`), was
written first against `scripts/interop-sealed.ts` with no media check: each of its three tests
failed, the faithful tree on `toEqual` over stdout (`MEDIA_SUCCESS` missing), the tampered tree and
the missing store on the exit status, `0` against `1`. Then, with the check written and the
writers as they were, the sealed half of the `interop` stage (`seal`, `open`, `check`) exited 1
with `conformance/out/python/sealed/media.json: missing; the python writer sealed no media store`
and the same line for Rust; the writers' `test_seals_the_store` and `seals_the_store` then sealed
the media store, and the stage passed.

## The port documents (T13, `lugos-8op.12`)

FR-PMD22 and FR-PMD21's matrix half (ADR 0026 §7). The gate tests ran with `bun test <file>` in
the pinned Bun image. `readmeProblems` of `m21-evidence.test.ts` was written first, with its
planted READMEs, and run on the tree while no port README had an "Images and files" section; its
Python and Rust halves are one test, so each language's row names it. FR-PMD21's tree check reads
the tree only once M21 is in exit, so it was run with that condition removed in an uncommitted copy
of the test, as in T3, then restored. The documents test of `scripts/test/conformance/media.test.ts`
(M20 T5, amended as ADR 0026 §7 says) was given T13's media bullet and `versioning.md` sentence
first.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD22 | python | `scripts/test/m21-evidence.test.ts` (`FR-PMD22:`) | the "Images and files" sections of `python/core/README.md` (its `python runnable` block) and `python/provider-http/README.md` | `3f2d26b6` | `toEqual` on the tree's READMEs: `[]` against `python/core/README.md: no "Images and files" section` and the same for `python/provider-http/README.md` (with the two Rust lines) |
| FR-PMD22 | rust | `scripts/test/m21-evidence.test.ts` (`FR-PMD22:`) | the "Images and files" sections of `rust/core/README.md` (its doctest) and `rust/provider-http/README.md` | `3f2d26b6` | `toEqual` on the tree's READMEs: `[]` against `rust/core/README.md: no "Images and files" section` and the same for `rust/provider-http/README.md` (with the two Python lines) |
| FR-PMD21 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD21:`) | the media bullet of `scripts/lib/compatibility.ts`, and so of `docs/compatibility.md` | `3f2d26b6` | `toEqual` on the tree's documents, the exit condition removed: `[]` against `docs/compatibility.md: the media bullet does not say that Python 0.1.0 and Rust 0.1.1 refuse a media record and that the repository's code reads it`; before it, the documents test of `media.test.ts` failed on `toContain` with the new bullet against the generated matrix |

## Exit evidence (T14, `lugos-8op.13`)

FR-PMD15 (ADR 0026 §7). The gate test ran with `bun test scripts/test/m21-evidence.test.ts -t
FR-PMD15` in the pinned Bun image. `parityProblems` of `m21-evidence.test.ts` was written first as
a stub returning `[]`, with its planted suite and maps (a missing row, a pending gap, a strict
`ts-only` gap, a divergence naming no row, a usage share under 90 %, a total that differs from the
suite's), and run red on its assertion before the function was written. Its tree half reads the
real maps only once the pin has moved, so it was run against an uncommitted dry run of the move (the
window emptied, the pin set to `24be643b`, whose reference files equal *X*'s, the spec suite
regenerated): it failed on the M20 and M21 rows the maps lacked, the same rows `check-parity`
listed, until the move commit added them. FR-PMD16 to FR-PMD18 needed no new test: their exit
branches (`IN_EXIT`) ran on the tree once M21 was put in exit, FR-PMD18's on this record with its
FR-PMD15 row.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD15 | gates | `scripts/test/m21-evidence.test.ts` (`FR-PMD15:`) | `parityProblems` of the test as a stub (`[]`) | `24be643b` | `toEqual` on the planted failing maps: `[]` against the nine problems naming each map, row and rule (`"u8" is pending`, `D-99 names no row of conformance/divergences.md`, `packages/core/test/acceptance/a.test.ts: missing row`, `core: 8 of 9 counted usage entries ported, under 90 %`, `14 entries in its rows, the spec suite lists 16`, `"A2" is a strict entry neither ported nor a divergence`, …) |

## T16 fixes (`lugos-8op.17`, finding F1)

The independent judgment of M21 (T15) found that the ported URL rules disagree with the reference
outside `parts.json`: both ports accepted `https://1.2.3.256/`, `https://xn--/` and
`https://[1::2::3]/`, which the reference's WHATWG `URL` refuses; Rust refused
`https://ex%61mple.test/` and Python a host with a tab inside it, which the reference accepts. The
generator `scripts/conformance/media/parts.ts` gained 26 run-input cases (an IPv4 host in its
shorthand and invalid forms, IPv6 hosts compressed, too short or too long and ending in an IPv4
address, an empty `xn--` label in either case, a valid Punycode label, percent-encoded hosts, a tab
and a newline inside the host); `conformance/fixtures/media/parts.json` was regenerated with `bun
scripts/conformance/generate.ts` in the pinned Bun image after `bun scripts/build.ts`, so each
verdict is the reference's (82 cases). The fixture tests were run before any port code changed,
Python's with its case count set to 82: Python failed 15 subtests (the IPv4, IPv6 and `xn--` cases
it accepted, `ex%FFample.test` that it decoded with replacement characters, and the tab and newline
it kept), Rust 14 cases (found by running its unchanged rule on each case; `cargo test` stops at the
first). Both then passed with the rules of WHATWG's host parser (divergence D-54 for what UTS 46
adds).

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD3 | python | `python/core/tests/conformance/test_media_parts.py` (`FR-PMD3:`) | the IPv4, IPv6, Punycode, percent-decoding and tab rules of WHATWG's host parser in `_url_rule` | `5bc7dd7d` | `assertEqual` on the verdict, subtest `url https://1.2.3.256/a.png` first: `{'accepted': True}` against the reference's `LugosConfigError` "run input part 1: url must be an absolute https: URL"; for the tab and the newline, that error against `{'accepted': True}` |
| FR-PMD3 | rust | `rust/core/tests/conformance_media_parts.rs` (`FR-PMD3:`) | the IPv4, IPv6, Punycode and percent-decoding rules of WHATWG's host parser in `url_rule` | `5bc7dd7d` | `assert_eq!` on the case "url https://1.2.3.256/a.png": `{"accepted": true}` against the reference's `LugosConfigError` "run input part 1: url must be an absolute https: URL" |

### N1 (`lugos-8op.22`): an IPv4 part too large for 64 bits

The delta judgment of the F1 fix found that Rust read a hexadecimal IPv4 part that overflows
`u64` as a name, so it accepted `https://0x10000000000000000/a.png` and
`https://1.0x10000000000000000/a.png`, which the reference refuses. The generator gained five
run-input cases, the overflow in hexadecimal, decimal and octal (`0x10000000000000000`,
`1.0x10000000000000000`, `99999999999999999999`, `1.2.3.099999999999999999999`,
`0777777777777777777777777`); `parts.json` was regenerated in the pinned Bun image (82 → 87
cases), each verdict the reference's: refused, "run input part 1: url must be an absolute https:
URL". Python's fixture test, its count set to 87, passed before any code changed; Rust failed on
the two hexadecimal cases (the second found by running again without the first), then passed once
a part of valid digits that overflows is read as a number too large for any address.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PMD3 | rust | `rust/core/tests/conformance_media_parts.rs` (`FR-PMD3:`) | `ipv4_number` in `url_rule` read a part whose digits overflow `u64` as no number, so the host was a name | `3fd87248` | `assert_eq!` on the case "url https://0x10000000000000000/a.png": `{"accepted": true}` against the reference's `LugosConfigError` "run input part 1: url must be an absolute https: URL" |

## T16 fixes (`lugos-8op.19` to `lugos-8op.21`)

The independent judgment of M21 (T15) found F3, F4, S3 and S4 (row "Maintainer: M21 D-53 ratified;
judgment findings before acceptance"). Each test below was run red on its assertion at base
`5bc7dd7d` before the code changed, in the pinned images (Rust 1.85.1, uv 3.11, Bun 1.4.5). S3 and
S4 change tests only, so their red is a mutation of the code, run with the new test, then restored.
F2 (`lugos-8op.18`) was fixed in a second commit, on base `50879368`: its check could not go into
`scripts/test/m21-evidence.test.ts`, a pinned file whose window entry FR-PMD0 refuses once the pin
has moved, so it is in the new `scripts/test/m21-fixes.test.ts` (decisions row "(agent) M21 T16
F2"). These rows name findings, not criteria, so FR-PMD18 does not count them.

| Finding | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| F3 | rust | `rust/core/tests/unit_run_checks.rs` (both tests) | `Agent::run` checked the input parts, and `Agent::resume` the state's version, before the per-run model's id, which the reference checks first | `5bc7dd7d` | `assert_eq!` on the message: `"run input: a list of parts must not be empty"`, and `"a resumed run takes no input and a state of version 1"`, against `"a per-run model must have the id test:scripted, not test:other"` |
| F4 | python | `python/provider-http/tests/transport/test_http.py` (`test_redirect_body_unread`) | `post` read a 3xx body before refusing it, and never closed it | `5bc7dd7d` | `assertEqual` on `(read, closed)`: `(True, False)` against `(False, True)` |
| F4 | python | `python/provider-http/tests/transport/test_stdlib.py` (`test_close_unread`) | closing the standard-library transport's body before its first chunk left the connection to the garbage collector (an async generator closed before it starts runs no `finally`) | `5bc7dd7d` | `assertEqual` on the warnings caught: `["unclosed <socket.socket …>"]` against `[]` |
| S3 | python | `python/ag-ui/tests/unit/test_run_finished_result.py` (`FR-PMD19:`) | the test checked only the properties the schema declares never `null`; mutation: `agui_event_to_json` writes a property `stray` (the earlier test passes) | `5bc7dd7d` | `assertEqual` on the schema's problems: `['event.stray: not allowed']` against `[]` |
| S4 | rust | `rust/provider-http/tests/unit_redirects.rs` (`FR-PMD20:`) | no assertion of the message; mutation: `Redirect refused: {status}` | `5bc7dd7d` | `assert_eq!` on the message: `"Redirect refused: 301"` against `"Redirect refused: HTTP 301"` |
| F2 | gates | `scripts/test/m21-fixes.test.ts` (`F2:`) | no check of the Python README's install section, which said that each package is on PyPI | `50879368` | `toEqual` on the tree's README: `[]` against `the install section does not say the wave-4 packages are not on PyPI` and `the install section says that every package is on PyPI` |
