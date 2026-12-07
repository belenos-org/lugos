# M16 — first tests observed red (FR-FU18)

Each capability's first test was written before the code it drives, and run while that code did
not exist yet or was a stub returning an empty value, so that it failed on its own assertion. Each
row is written before the code. The capabilities of FR-FU3 to FR-FU15 and FR-FU19 have their rows
in the table "Capabilities", the gates of FR-FU0 to FR-FU2, FR-FU16 and FR-FU17 and the exit
evidence of FR-FU18 theirs in the tables "Gates" and "Exit". `scripts/test/m16-evidence.test.ts`
(`FR-FU18:`, T13) checks that every M16 criterion has a row, that each named test exists and
carries its criterion, that each capability has a row in each of its languages, and that each API
element a Snapshot cell names (in a code span between the parentheses after the snapshot's path;
`name(arg)` for a parameter, `Owner.member` for a member of a declaration) is in that snapshot.
That each such element was absent at `3213bca1`, the commit M16 started from, is checked with git
on the host, since the images have none ("API elements absent at `3213bca1`" below).

## Gates (T1)

The pin record, the pin window and the gates that read them (ADR 0020 §1). The gate tests run in
the pinned Bun image (`bun test <file>`); the base is the commit the task started from.

| Criterion | First test | Stub at start | Base | First failing assertion |
|---|---|---|---|---|
| FR-FU2 (the record against git) | `scripts/test/pin-record.test.ts` | `requestsFor`, `captureRecord`, `verifyRecord` of `scripts/lib/pin-record.ts` returning no request, an empty record and no problem | `4481cd03` | `toEqual` on the captured record's `files`: `{}` against the SHA-256 of the nine planted identities; then `[]` against the wrong-blob problem; then `not.toEqual([])` on empty `git cat-file --batch` output |
| FR-FU0 | `scripts/test/pin-window.test.ts` (the six `FR-FU0:` cases) | `checkReference` of `scripts/lib/pin.ts` returning `[]`, and no `conformance/unpinned.json` | `4481cd03` | `toBeGreaterThan(0)` on the real window's entries: `0`; `toEqual` on the package above its target: `[]` against `packages/core: 11 non-test lines, above its size target of 10 …`; likewise for each unlisted change, the stale listing, the uncited decision and the missing `AMENDED` row; `toBe(13)` on the M17 rows: `0` |
| FR-FU1 | `scripts/test/pin-window.test.ts` (`FR-FU1:`) | `buildPinnedSuite` of `scripts/conformance/spec-suite.ts` delegating to `buildSpecSuite` (the generator before T1) | `4481cd03` | `toEqual` on the suite: `files` 3 against 2 (the listed new file present) and the listed changed file's new `template` entry against its committed `each` entry |
| FR-FU2 (the pin files agree) | `scripts/test/pin-window.test.ts` (the two `FR-FU2:` cases) | `checkPinAgreement` of `scripts/lib/pin.ts` returning `[]` | `4481cd03` | `toEqual` on the planted `PIN` naming another commit: `[]` against `scripts/conformance/fixtures.ts: names the pin beef456, but conformance/pin.json names cafe123`; the scan of the gate tests: `[]` against `m15-evidence.test.ts`, `spec-suite.test.ts` and `runs.test.ts`, which named the pin outside a title |
| FR-GOV1's amendment table | `scripts/test/pin-window.test.ts` (`the amendment table of FR-GOV1`) | `checkAmendedHashes` of `scripts/lib/frozen.ts` returning `[]` | `4481cd03` | `toEqual` on a changed, unlisted core file: `[]` against `packages/core/src/a.ts: differs from its recorded hash and the amendment table does not list it` |

## Gates (T10)

The six frozen references of `lugos-602` (FR-FU16), run as the T1 gates are. The case was written
first and run with the six files unchanged; its last assertion was also observed alone (the two
direct checks disabled for that run, then restored), so that the scan of every reference source is
seen to catch the six.

| Criterion | First test | Stub at start | Base | First failing assertion |
|---|---|---|---|---|
| FR-FU16 | `scripts/test/layout.test.ts` (`FR-FU16:`) | none: the six files at the base, with their pre-M17 URLs and comments | `aa901650` | `toContain` on `describe-properties-with-the-schema-subset.test.ts`: no `// https://github.com/belenos-org/lugos/tree/main/typescript/packages/a2ui/README.md#supported-scope` line (it named `blob/main/packages/a2ui/README.md`); the scan alone: `toEqual([])` against the six, the four `blob/main/packages/…` URLs and the two `packages/AGENTS.md` comments |

## Gates (T12)

The pin move (ADR 0020 §1). T12 wrote `scripts/test/m16-evidence.test.ts` in the move's own commit
(`cc3da99f`), since the test may exist only after *X* (FR-FU17); its red was not recorded then. T13
observed it against the tree before the move: a scratch worktree at *X* = `90cce01e`, the test
copied in, run in the pinned Bun image (`bun test ./scripts/test/m16-evidence.test.ts`).

| Criterion | First test | Stub at start | Base | First failing assertion |
|---|---|---|---|---|
| FR-FU17 | `scripts/test/m16-evidence.test.ts` (`FR-FU17:`) | none: the tree of the window's last commit, `conformance/pin.json` naming `d93b935` and the window open | `90cce01e` | the pin's record and the pin files' agreement passed (they name `d93b935` consistently); `toEqual({})` on the window: the 44 files it listed (the thirteen M17 rows, the six files of `lugos-602` and the M16 rows) |

## Exit (T13)

| Criterion | First test | Stub at start | Base | First failing assertion |
|---|---|---|---|---|
| FR-FU18 | `scripts/test/m16-evidence.test.ts` (`FR-FU18:`) | none: this record as T12 left it, and the glossary as T11 left it | `8f19ce0e` | `toEqual([])` on the record's problems: three Snapshot cells named an element in a form no snapshot holds (`options.redact`, `redact=`, and `@lugos/testing/contracts` read as an element); with that assertion disabled for one run, `toEqual([])` on the criteria without a row: `FR-FU17`, `FR-FU18`; with that one disabled too, `toBe(1)` on the glossary's *Resume refusal* rows: 2 (one from the specification, one from T5). The cells were rewritten in the readable form (and the ag-ui cell, whose `release` and `AguiResume` named no new element, as `none`), the two rows above added, and the specification's *Resume refusal* row removed |

## Capabilities

| Capability | Criterion | Language | First test | Snapshot | Missing at start | Base | First failing assertion |
|---|---|---|---|---|---|---|---|
| Elysia resume refusals reported (`approvals.onRefusal`) | FR-FU8 | TypeScript | `typescript/packages/elysia/test/acceptance/refusals.test.ts` (`FR-FU8:`) | `typescript/api/elysia.d.ts` (`LugosApprovals.onRefusal`) | `onRefusal` absent from `LugosApprovals` and never called; no option check | `aa901650` | `toEqual` on the reported refusals: `[]` against the seven pre-desk refusals (404, 404, 400, 400, 403, 403, 409, each with `actor`, `requestIds` and `runId` when one run is known); with the hook called, `toThrow` on the plugin built with `onRefusal: 'audit'`: the plugin was built, no `LugosConfigError` |
| A failing `onRefusal` answers 500 | FR-FU9 | TypeScript | `typescript/packages/elysia/test/acceptance/refusals.test.ts` (`FR-FU9:`) | `typescript/api/elysia.d.ts` (`LugosApprovals.onRefusal`) | `onRefusal` never called | `aa901650` | `toBe(500)` on the resume refused by `canAnswer` with a throwing `onRefusal`: received 403 |
| AG-UI releases a resumed run's claim when no work can have happened | FR-FU6 | TypeScript | `typescript/packages/ag-ui/test/acceptance/claim-release.test.ts` (`FR-FU6:`) | none (`typescript/api/ag-ui.d.ts`: the `release` doc of `AguiResume` changed; no new element) | no release once the run started (the handler before T4) | `aa901650` | `toEqual` on the log of a resume whose run emits `run.started` then `run.error`: `["run.started", "run.error"]` against `["run.started", "run.error", "released"]` |
| AG-UI keeps the claim of a non-durable resume that approved a tool call, and of a run that made progress | FR-FU7 | TypeScript | `typescript/packages/ag-ui/test/acceptance/claim-release.test.ts` (`FR-FU7:`) | none | the durable-or-no-approved-tool condition, with the minimal code that turned FR-FU6 green (release on any `run.error` right after `run.started`) | `aa901650` | `toEqual` on the log of a non-durable resume that approved `publish`, refused before its first pull: `["run.started", "run.error", "released"]` against `["run.started", "run.error"]` |
| `redact` on the evaluation event | FR-FU10 | TypeScript | `typescript/packages/otel/test/acceptance/evaluation-redact.test.ts` | `typescript/api/otel.d.ts` (`evaluationEvent.redact`) | the `redact` option of `evaluationEvent` (an unknown option, ignored) | `aa901650` | `toStrictEqual` on the event with `content: 'event'` and `redact`: `gen_ai.evaluation.explanation` was `"The answer repeats the customer address jane@example.com."` against `"… [email]."` |
| `redact` on the evaluation event | FR-FU10 | Python | `python/otel/tests/acceptance/test_evaluation_redact.py` | `python/api/otel.pyi` (`evaluation_event(redact)`) | the `redact` keyword of `evaluation_event`, accepted and ignored | `aa901650` | `assertEqual` on the attributes with `content="event"` and `redact`: `'… jane@example.com.'` against `'… [email].'` |
| `redact` on the evaluation event | FR-FU10 | Rust | `rust/otel/tests/acceptance_evaluation_redact.rs` | `rust/api/otel.txt` (`EvaluationEventOptions`, `evaluation_event(record: &Evaluation, options: EvaluationEventOptions)`) | `EvaluationEventOptions` and the new `evaluation_event` signature, `redact` ignored | `aa901650` | `assert_eq!` on the attributes with `EvaluationContent::Event` and `redact`: `"… jane@example.com."` against `"… [email]."` |
| `memoryVectorPort().listDocuments` (T7) | FR-FU11 | TypeScript | `typescript/packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts` (the three `FR-FU11:` cases) | `typescript/api/testing.d.ts` (`ListableVectorPortShape`, `memoryVectorPort(): ListableVectorPortShape`) | `ListableVectorPortShape` declared and `listDocuments` a stub answering `{ items: [] }` | `aa901650` | `toEqual` on the first page: `[]` against `B`, `a` with their fingerprints (and against `a`, `b` in the deletion case); `rejects.toThrow(LugosConfigError)` on limit 0: the promise resolved |
| `listableVectorPortContract` (T7) | FR-FU12 | TypeScript | `typescript/packages/testing/test/contracts/listable-vector-port-cases.test.ts` (`FR-FU12:`) | `typescript/api/testing.d.ts` (`listableVectorPortContract`, `ListableVectorPortShape`) | `listableVectorPortContract` a stub answering `[]` | `aa901650` | `toBeGreaterThanOrEqual(6)` on the number of cases: `0` (as first written; the test now asserts the four cases with `toHaveLength(4)`) |
| `ListableVectorPort` (T7) | FR-FU12 | TypeScript | `typescript/packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts` (`FR-FU12:`) | `typescript/api/rag.d.ts` (`ListableVectorPort`) | `ListableVectorPort` declared (a type, nothing at run time), and the contract still the stub above | `aa901650` | `toBeGreaterThanOrEqual(6)` on the number of cases run against the adapter: `0` (as first written; now `toHaveLength(4)`) |
| A failed save reports its held usage | FR-FU4 | TypeScript | `typescript/packages/core/test/unit/unsaved-usage.test.ts` (both `FR-FU4:` cases; first run under `test/acceptance/`, moved to `test/unit/` before the commit, decisions, 7 Dec, "(agent) M16 T2 stop resolved") | none (`api/core.d.ts` unchanged) | `unsaved()` emitting only the held `run.started` | `b81639e4` | `toEqual` on the event kinds of the settle save rejected: `[…, 'tool.call', 'run.error']` against `[…, 'tool.call', 'usage', 'run.error']`; on the transition of a recovery from the reply checkpoint whose created save fails: `['run.started', 'run.error']` against `['run.started', 'usage', 'run.error']` |
| The usage of generated runs whose saves fail | FR-FU4 | TypeScript | `typescript/packages/core/test/unit/failed-save-usage.test.ts` (property case, 200 runs, seed 20261207) | none | as above | `b81639e4` | `toEqual` on case 1 (three write tool calls, the save at index 4, the first settle save, rejected): the usage events' sum against the doubles' count, short of the held tool usage `{ inputTokens: 3, outputTokens: 5 }` |
| A batch's tool-phase requests in call order | FR-FU3 | TypeScript | `typescript/packages/core/test/unit/interrupt-order.test.ts` (first `FR-FU3:` case; held in T2's ready patch, lands with the pin move, T12; first run under `test/acceptance/`) | none (`api/core.d.ts` unchanged) | `interrupt()` listing the requests in settle order | `b81639e4` with the FR-FU4 change | `toBe` on the events' bytes of `approve, look, approve` across the six orders: an order that settles call 2 first lists `c2` with `id-3` before `c0` with `id-4`. The second `FR-FU3:` case (a `beforeTool` request first, a single request) passed at start, as intended: it holds the bytes of `3213bca1` |
| A batch's tool-phase requests in call order, observed red again at the pin move (T12) | FR-FU3 | TypeScript | `typescript/packages/core/test/unit/interrupt-order.test.ts` (first `FR-FU3:` case, applied from T2's ready patch with the fix held back) | none (`typescript/api/core.d.ts` unchanged) | `interrupt()` listing the requests in settle order (the ready patch's test applied, its fix not yet) | `24059020` | `toBe` on the events' bytes of `approve, look, approve` across the six orders: an order that settles call 2 first lists `c2` with `id-3` before `c0` with `id-4`, as in T2; green once the patch's fix was applied (`4e9437cb`; decisions, 7 Dec, "(agent) M16 T12 (`lugos-ppx.14`): FR-FU3 applied in three languages, the window's last commit") |
| `memory_vector_port().list_documents` (T8) | FR-FU11 | Python | `python/testing/tests/usage/test_list_the_documents_of_a_memory_vector_port.py` (the three `FR-FU11:` cases) | `python/api/testing.pyi` (`ListableVectorPortShape`, `DocumentPageShape`, `ListedDocumentShape`, `memory_vector_port() -> ListableVectorPortShape`) | the three shapes declared and `list_documents` a stub answering `{"items": []}` | `ef26effd` | `assertEqual` on the first page: `[]` against `B`, `a` with their fingerprints (and against `a`, `b` in the deletion case); `assertRaises(LugosConfigError)` on limit 0, 1,001 and 1.5: not raised; `assertEqual` on the length of the page of limit 1,000: `0 != 5` |
| `listable_vector_port_contract` (T8) | FR-FU12 | Python | `python/testing/tests/contracts/test_listable_vector_port_cases.py` (`FR-FU12:`) | `python/api/testing.pyi` (`listable_vector_port_contract`) | `listable_vector_port_contract` a stub answering `[]` | `ef26effd` | `assertEqual` on the number of cases: `0 != 4` |
| `ListableVectorPort` (T8) | FR-FU12 | Python | `python/rag/tests/usage/test_check_a_listable_vector_store_with_the_contract.py` (`FR-FU12:`) | `python/api/rag.pyi` (`ListableVectorPort`, `DocumentPage`, `ListedDocument`) | `ListableVectorPort` and its two typed dicts not declared (types only, nothing at run time); the contract already implemented, since the Python slices ran testing first | `ef26effd` | no assertion reached: the module's import failed (`ImportError: cannot import name 'DocumentPage' from 'lugos.rag'`), the red a declaration with no run-time behaviour can show; its assertions (four cases, each passing, then an empty store after the erasing loop) were first observed green once the declarations existed |
| `MemoryVectorPort`'s `ListableVectorPortShape` (T8) | FR-FU11 | Rust | `rust/testing/tests/usage_list_the_documents_of_a_memory_vector_port.rs` (the three `FR-FU11:` tests) | `rust/api/testing.txt` (`ListableVectorPortShape`, `DocumentListQueryShape`, `DocumentPageShape`, `ListedDocumentShape`, `impl ListableVectorPortShape for MemoryVectorPort`) | the shapes declared and `list_documents` a stub answering an empty page | `ef26effd` | `assert_eq!` on the first page: `[]` against `B`, `a` with their fingerprints (and against `a`, `b` in the deletion case); `unwrap_err()` on limit 0: the page was `Ok` |
| `listable_vector_port_contract` (T8) | FR-FU12 | Rust | `rust/testing/tests/unit_listable_vector_port_cases.rs` (`FR-FU12:`) | `rust/api/testing.txt` (`listable_vector_port_contract`) | `listable_vector_port_contract` a stub answering no case | `ef26effd` | `assert_eq!` on the number of cases: `0` against `4` |
| `ListableVectorPort` (T8) | FR-FU12 | Rust | `rust/rag/tests/usage_check_a_listable_vector_store_with_the_contract.rs` (`FR-FU12:`) | `rust/api/rag.txt` (`ListableVectorPort`, `DocumentListQuery`, `DocumentPage`, `ListedDocument`) | `ListableVectorPort` and its types declared, and the contract still the stub above | `ef26effd` | `assert_eq!` on the number of cases run against the adapter: `0` against `4` |
| A failed save reports its held usage | FR-FU4 | Python | `python/core/tests/unit/test_unsaved_usage.py` (both `FR-FU4:` cases; `Ports: none` during the window) | none (`python/api/core.pyi` unchanged) | `_unsaved()` emitting only the held `run.started` | `ef26effd` | `assertEqual` on the event kinds of the settle save rejected (and thrown): `[…, 'tool.call', 'run.error']` against `[…, 'tool.call', 'usage', 'run.error']`; on the transition of a recovery from the reply checkpoint (and the model checkpoint) whose created save fails: `['run.started', 'run.error']` against `['run.started', 'usage', 'run.error']` |
| The usage of generated runs whose saves fail | FR-FU5 | Python | `python/core/tests/unit/test_transition_properties.py` (`FR-FU5:` property case, 200 runs, seed 1414, the exemption of unsaved executions removed) | none | as above | `ef26effd` | `assertEqual` on case 34, ended by `run_store_failed`: the usage events' sum `Usage(input_tokens=782, …, estimated=True)` against the state's usage `Usage(input_tokens=1173, …)`, short of the charge held behind the failed save |
| A failed save reports its held usage | FR-FU4 | Rust | `rust/core/tests/unit_unsaved_usage.rs` (both `FR-FU4:` tests; `Ports: none` during the window) | none (`rust/api/core.txt` unchanged) | `unsaved()` emitting only the held `run.started` | `ef26effd` | `assert_eq!` on the event kinds of the settle save rejected: `["run.started", "step.started", "usage", "tool.call", "run.error"]` against `[…, "tool.call", "usage", "run.error"]`; on the transition of a recovery from the reply checkpoint whose created save fails: `["run.started", "run.error"]` against `["run.started", "usage", "run.error"]` |
| The usage of generated runs whose saves fail | FR-FU5 | Rust | `rust/testing/tests/unit_transition_properties.rs` (`FR-FU5:` property case, 200 runs, `seeded_random(1414)`, now with saves that fail or are lost, begin and settle saves, and tool usage) | none | as above | `ef26effd` | `assert_eq!` on case 96 of the first version, ended by `run_store_failed`: the usage events' sum `{ input_tokens: 2, output_tokens: 5 }` against the state's usage `{ 2, 10 }`; the shell was then made to answer each save before the next fact (as the runtime and the Python shell do), and the test re-run against the base core: case 8, `{ 1, 3 }` against `{ 3, 7 }` |
| A batch's tool-phase requests in call order | FR-FU3 | Python | `python/core/tests/unit/test_interrupt_order.py` (first `FR-FU3:` case; held in T3's ready patch `m16t3-frfu3-python.patch`, lands with the pin move, T12) | none (`python/api/core.pyi` unchanged) | `_interrupt()` listing the requests in settle order | `24ee4ca5` | `assertEqual` on the JSON text of the events and state of `approve, look, approve` (likewise `ask, look, ask` and `approve, look, ask`) across the six orders: an order that settles call 2 first lists `c2` before `c0`. The second `FR-FU3:` case (a `beforeTool` request first, a single request) passed at start, as in the reference |
| A batch's tool-phase requests in call order | FR-FU3 | Rust | `rust/core/tests/unit_interrupt_order.rs` (first `FR-FU3:` test; held in T3's ready patch `m16t3-frfu3-rust.patch`, lands with the pin move, T12) | none (`rust/api/core.txt` unchanged) | `interrupt()` listing the requests in settle order | `24ee4ca5` | `assert_eq!` on the JSON text of the events and state of `approve, look, approve` across the six orders: an order that settles call 2 first gives the interrupts `(c2, id-3), (c0, id-4)` against `(c0, id-3), (c2, id-4)`. The second `FR-FU3:` test passed at start, as in the reference |
| The key-rotation and conversation-search recipes (T11) | FR-FU15 | TypeScript | `scripts/test/m16-recipes.test.ts` (the two first `FR-FU15:` cases) | none (documents only) | no `### Recipe:` section in the governance and rag guides | `da013537` | `toHaveLength(1)` on the governance guide's recipe sections whose title names a key: `0`; likewise on the rag guide's whose title names a conversation: `0`. The third `FR-FU15:` case (a planted type error fails the check; 16 guides) passed at start, as intended: it checks the check |
| The Rust core's cost per step independent of the run's length (`History`) | FR-FU13 | Rust | `rust/core/tests/acceptance_step_cost.rs` (`FR-FU13:`; a request-dropping model, debug build, thread CPU time from `/proc/thread-self/schedstat`) | `rust/api/core.txt` (`History`, `ModelRequest::messages: History`, `PreparedRequest::messages: History`, `StepContext::messages: History`, `StepContext::new(run_id: String, step: u64, messages: History`) | `History` absent: the run copied its whole history into each model request | `e82a3235` | `assert!` on the 10,000-step run's CPU time under 5 s: `10,000 steps took 18.837456947s of CPU time` (MSRV image, 1.85.1); the 20,000-step bound was not reached. After the change, three runs gave 0.342 s, 0.349 s and 0.354 s for 10,000 steps and 0.689 s, 0.704 s and 0.698 s for 20,000 (ratio 2.0) |
| What a model or a middleware keeps of a request or step context does not change | FR-FU14 | Rust | `rust/core/tests/acceptance_shared_history.rs` (`FR-FU14:`) | `rust/api/core.txt` (`History`) | `History` absent | `e82a3235` | no assertion reached: the test did not compile (`unresolved import lugos_core::History`). A guard: with `History` aliased to `Vec<Message>` in a scratch copy, its assertions passed on the base, which copies the history at each step; they are the oracle of a wrong copy-on-write (a kept history that grew) |
| `lugos.core.json_text` writes the reference's JSON text (T15) | FR-FU19 | Python | `python/core/tests/conformance/test_json_text.py` (both `FR-FU19:` cases) | `python/api/core.pyi` (`json_text`) | `json_text` not exported by `lugos.core` (a private writer of the same name in `_domain/model_call.py`); then a public stub answering `""` | `e82a3235` | first run, no assertion reached: `ImportError: cannot import name 'json_text' from 'lugos.core'`; with the stub, `assertEqual` on the jcs.json case `1e20 is written in full`: `'' != '100000000000000000000'`, and on each of the 24 Bun-written texts (37 failures in all), e.g. `'' != '{"2":4,"10":2,"4294967294":7,"b":1,"a":3,"01":5,"4294967295":6}'` |
| No package keeps a private JSON text writer (T15) | FR-FU19 | Python | `python/core/tests/conformance/test_one_json_writer.py` (`FR-FU19:`) | none | the six other copies of the ECMAScript number writer, with `json_text` already exported | `e82a3235` | `assertEqual` on the files that hold a writer: `['evals/src/lugos/evals/_domain/json.py', 'otel/src/lugos/otel/_domain/json.py', 'provider-http/src/lugos/provider_http/_mapping/request.py', 'rag/src/lugos/rag/_domain/json.py', 'testing/src/lugos/testing/_canonical.py', 'tools/src/lugos/tools/_domain/json.py'] != []` |

Two tests carry `FR-FU4:` without a row of their own: the Python and Rust ports of
`failed-save-usage.test.ts` (`python/core/tests/unit/test_failed_save_usage.py`,
`rust/core/tests/unit_failed_save_usage.rs`), written at the pin move after T3's fix had landed, so
they passed at start; FR-FU4's red in both languages is in T3's rows above, and the property's in
FR-FU5's.

## API elements absent at `3213bca1`

Checked in T13 on the host: for each Snapshot cell above that names elements, the snapshot as it
was at `3213bca1` (`git show 3213bca1:<path>`) was read with the rule `m16-evidence.test.ts`
applies to today's.

| Snapshot | Element | At `3213bca1` | Now |
|---|---|---|---|
| `typescript/api/elysia.d.ts` | `LugosApprovals.onRefusal` | absent | present |
| `typescript/api/otel.d.ts` | `evaluationEvent.redact` | absent | present |
| `python/api/otel.pyi` | `evaluation_event(redact)` | absent | present |
| `rust/api/otel.txt` | `EvaluationEventOptions` | absent | present |
| `rust/api/otel.txt` | `evaluation_event(record: &Evaluation, options: EvaluationEventOptions)` | absent | present |
| `typescript/api/testing.d.ts` | `ListableVectorPortShape` | absent | present |
| `typescript/api/testing.d.ts` | `memoryVectorPort(): ListableVectorPortShape` | absent | present |
| `typescript/api/testing.d.ts` | `listableVectorPortContract` | absent | present |
| `typescript/api/rag.d.ts` | `ListableVectorPort` | absent | present |
| `python/api/testing.pyi` | `ListableVectorPortShape` | absent | present |
| `python/api/testing.pyi` | `DocumentPageShape` | absent | present |
| `python/api/testing.pyi` | `ListedDocumentShape` | absent | present |
| `python/api/testing.pyi` | `memory_vector_port() -> ListableVectorPortShape` | absent | present |
| `python/api/testing.pyi` | `listable_vector_port_contract` | absent | present |
| `python/api/rag.pyi` | `ListableVectorPort` | absent | present |
| `python/api/rag.pyi` | `DocumentPage` | absent | present |
| `python/api/rag.pyi` | `ListedDocument` | absent | present |
| `rust/api/testing.txt` | `ListableVectorPortShape` | absent | present |
| `rust/api/testing.txt` | `DocumentListQueryShape` | absent | present |
| `rust/api/testing.txt` | `DocumentPageShape` | absent | present |
| `rust/api/testing.txt` | `ListedDocumentShape` | absent | present |
| `rust/api/testing.txt` | `impl ListableVectorPortShape for MemoryVectorPort` | absent | present |
| `rust/api/testing.txt` | `listable_vector_port_contract` | absent | present |
| `rust/api/rag.txt` | `ListableVectorPort` | absent | present |
| `rust/api/rag.txt` | `DocumentListQuery` | absent | present |
| `rust/api/rag.txt` | `DocumentPage` | absent | present |
| `rust/api/rag.txt` | `ListedDocument` | absent | present |
| `rust/api/core.txt` | `History` | absent | present |
| `rust/api/core.txt` | `ModelRequest::messages: History` | absent | present |
| `rust/api/core.txt` | `PreparedRequest::messages: History` | absent | present |
| `rust/api/core.txt` | `StepContext::messages: History` | absent | present |
| `rust/api/core.txt` | `StepContext::new(run_id: String, step: u64, messages: History` | absent | present |
| `python/api/core.pyi` | `json_text` | absent | present |

Every element was absent at `3213bca1` and is present now. The ag-ui row names none: T4 changed
only the documentation of `AguiResume.release`.
