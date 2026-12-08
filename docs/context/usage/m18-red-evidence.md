# M18 — first tests observed red (FR-PRT20)

Each criterion's first test is written before the code it drives, and run while that code does
not exist yet or is a stub returning an empty value, so that it fails on its own assertion. Each
row is written before the code. `scripts/test/m18-evidence.test.ts` (`FR-PRT20:`) checks that each
row names a criterion of M18 in one of its languages and a first test that exists and carries the
criterion's ID; once M18 is in exit, it also checks that every criterion has a row in each of its
languages ("gates" for the criteria checked by the gate tests under `scripts/test/`).

## Gates (T1)

The wave-3 gates and the pin window (ADR 0021 §2 and §9). The gate tests run with `bun test
<file>`; the base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT0 | gates | `scripts/test/m18-evidence.test.ts` (`FR-PRT0:`) | no window entry in `conformance/unpinned.json` | `195b95ab` | `toEqual` on the window's T1 gate tests: `[]` against the ten pinned gate tests of ADR 0021 §2 |
| FR-PRT1 | gates | `scripts/test/parity-wave3.test.ts` (`FR-PRT1:`) | `WAVE_3`, `waveStatuses` and `ParityInput.wave3Status` of `scripts/lib/parity.ts` as stubs (`[]`, two `null`s, ignored) | `195b95ab` | `toEqual` on `WAVE_3`: `[]` against `['context', 'models', 'governance']` |
| FR-PRT2 | gates | `scripts/test/parity-wave3.test.ts` (`FR-PRT2:`) | `waveThresholds` reading only waves 1 and 2 | `195b95ab` | `toEqual` on the planted wave-3 usage below 90 %: `[]` against `models: 8 of 10 counted usage entries ported` |
| FR-PRT3 | gates | `scripts/test/parity-wave3.test.ts` (`FR-PRT3:`) | the wave-3 targets of `SIZE_TARGETS_PY` and `SIZE_TARGETS_RS`; `SIZE_TRIPWIRES_PY`, `SIZE_TRIPWIRES_RS` and `languageSizeFailures` of `scripts/lib/size-languages.ts` as stubs (`{}`, `{}`, `[]`); `scripts/report-size.ts` only warning | `195b95ab` | `toMatchObject` on `SIZE_TARGETS_PY`: the eight M15 keys against `context: 320, models: 500, governance: 1750` |
| FR-PRT20 | gates | `scripts/test/m18-evidence.test.ts` (`FR-PRT20:`) | this record | `195b95ab` | `toBe(true)` on the record's existence: `false` |

## Fixtures (T2)

The wave-3 fixtures (ADR 0021, section 3), generated from the reference and checked through its
library. The test runs with `bun test scripts/test/conformance/wave3.test.ts`; the base is the
commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT4 | gates | `scripts/test/conformance/wave3.test.ts` (`FR-PRT4:`) | `wave3Fixtures`, `wave3Problems` and `envelopeFixture` of `scripts/conformance/wave3/index.ts` as stubs (an empty map, `[]`, an empty fixture), wired into `fixtures.ts` | `496d976d` | `toEqual` on the wave-3 files the generator writes: `[]` against the twelve files under `conformance/fixtures/{models,context,governance}`; in the other four tests, `toBe(true)` on the presence of `governance/envelopes.json`, `models/cache-keys.json` and `governance/aes-256-gcm-cavp.json`: `false` |

## Rust context (T6)

The crate `lugos-context` (ADR 0021, section 4), written with its public API in place and every
body a stub: `redact_messages` returning the messages unchanged, the three middleware returning the
request unchanged, `compaction` accepting every option, the private `sha256` returning `""`. The
tests run with `cargo test -p lugos-context`; the base is the commit the task started from. The
other first reds of the crate, observed in the same run: FR-CTX12 (`request 6`: the planned
messages against `[system, summary 1, …tail]`), FR-CTX13 (`case 0`: `history question 2` against
`summary 0`), FR-CTX14 (`[]` against the one reported usage), FR-CTX15 (`[a, b, c, d]` twice
against `[a, b, c]`), FR-CTX16 (the user text `Where is order K-7731?` against `Where is order
[id]?`), the usage tests (`keep_steps` 0 accepted; the summary missing; `open_ticket` offered;
`ada@example.org` sent), and SHA-256 against FIPS 180-4 (`""` against the empty text's digest).

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT5 | Rust | `rust/context/tests/conformance_context.rs` (`FR-PRT5:`) | `compaction`, `redaction`, `redact_messages` and `sha256` as stubs | `38e69f6b` | `assert_eq!` on the redaction fixture's first call `after`: the request with `Mail ana@example.org, phone 555-0100.` against `Mail [user], phone [user].`; on the compaction fixture's first call `requestBytes`: `0` (the trigger never ran) against `285` |
| FR-PRT17 | Rust | `rust/context/tests/unit_public_names.rs` (`FR-PRT17:`) | the usage exclusions (`tests/usage/exclusions.json` as `{}`) | `38e69f6b` | `assert!` on the names neither used nor excluded: `["Summarize", "Trigger", "Select"]` against none |

## Rust models (T7)

The criteria of `lugos-models` (ADR 0021, sections 3 and 7). Each test ran red against a stub of
the code under test, with `cargo test --offline -p lugos-models --test <file>` in `rust/`; the
base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT6 | Rust | `rust/models/tests/conformance_cache_keys.rs` (`FR-PRT6:`) | the default key, a stub returning `""` | `38e69f6b` | `assert_eq!` on the first scenario's key: `""` against `384dbe968e1a7fbdf1e612fa6cf45fa9f731f94e033b122ff68ed704ca79c2f7` |
| FR-PRT7 | Rust | `rust/models/tests/acceptance_flush.rs` (`FR-PRT7:`) | `cached_model` as a stub that streams the inner port and queues nothing | `38e69f6b` | `assert_eq!` on the second run after `flush()`: `(None, None)` against `(Some(End), Some("We open at 9."))` |
| FR-PRT8 | Rust | `rust/models/tests/acceptance_refresh.rs` (`FR-PRT8:`) | `CachedPromptSource::get` as a stub answering `config_invalid` | `38e69f6b` | `expect("a prompt")` on the first fetch: the stub's `config_invalid` error |
| FR-PRT9 | Rust | `rust/models/tests/acceptance_release.rs` (`FR-PRT9:`) | `rate_limited`'s stream as an empty stream that never acquires | `38e69f6b` | `assert_eq!` on the releases after the stream ends: `0` against `1` |
| FR-PRT17 | Rust | `rust/models/tests/unit_usage_names.rs` (`FR-PRT17:`) | the usage tests (`tests/usage_*.rs`) | `38e69f6b` | `assert_eq!` on the public names neither used nor excluded: the 27 names of `lib.rs` against `[]` |

## Rust generic store shapes (T8a)

The shapes of `lugos-hitl` and `lugos-testing` generic over their slots, and `opaque_field_contract`
(ADR 0021, section 5). The tests run with `cargo test -p <crate> --test <file>` in `rust/`; the
base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT10 | Rust | `rust/hitl/tests/acceptance_generic_shapes.rs` (`FR-PRT10:`) | `opaque_field_contract` of `lugos-testing` as a stub returning no case, beside the generic shapes and `MemoryRunStore::<Value>::managed` it needs to compile; the same stub first failed the ported `FR-GOV6:` tests of `rust/testing/tests/unit_lifecycle_cases.rs` and `rust/hitl/tests/acceptance_managed_stores.rs` and the two `opaque fields:` tests of `usage_keep_runs_and_approvals_per_tenant.rs` | `38e69f6b` | `assert_eq!` on the number of opaque-field cases: `0` against `2` |

## Governance in Rust (T8a, part B)

The crate `lugos-governance` without the encrypted wrapper (ADR 0021, section 5). The tests run
with `cargo test -p lugos-governance`; the base is the commit the task started from. The red run
stubbed `AuditOptions::send` (every entry dropped, accepted) and `forget` (nothing deleted); the
store contracts, interleavings and type bounds of FR-GOV9 and FR-GOV10 were observed red with
`scoped` dropping its scope (`acceptance_stores.rs:113`, `left: []` against `["run-1"]`).

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT11 | Rust | `rust/governance/tests/conformance_audit.rs` (`FR-PRT11:`) | `AuditOptions::send` as a stub accepting every entry without calling the sink | `38e69f6b` | `assert_eq!` on the lines of `scripted-run` step 0: `[]` against the reference lines, from `{"at":5000,"actor":"ops","tenant":"acme","type":"run.started",…}` |

## Python context (T3)

`python/context` (ADR 0021 §4). The tests run with `python -m unittest` from `python/context` in the
uv 3.11 image; the base is the commit the task started from. Every ported reference entry was
observed red the same way, against the same stubs (`compaction`, `redaction` and
`tool_selection` returning a middleware whose `prepare_model` returns the request unchanged,
`redact_messages` returning `[]`): 16 failures on their assertions and one `IndexError` (the
usage test indexing the empty `redact_messages` result).

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT5 | Python | `python/context/tests/conformance/test_context_fixtures.py` (`FR-PRT5:`) | `lugos.context` as stubs: each middleware's `prepare_model` returning the request unchanged | `38e69f6b` | `assertEqual(len(asked), len(expected))`: `0 != 7` (the trigger never ran) in each compaction case; `assertEqual` on the redaction calls: `Mail ana@example.org, phone 555-0100.` against `Mail [user], phone [user].` in each redaction case |
| FR-PRT17 | Python | `python/context/tests/test_package.py` (`FR-PRT17:`) | the usage tests under `python/context/tests/usage/` (moved aside for the run) | `38e69f6b` | `assertEqual(unused, [])`: the nine names of `lugos.context.__all__` against `[]` |

## Python generic store shapes and governance without encryption (T5a)

The generic store shapes, `opaque_field_contract` and `lugos.governance` without `encrypted`
(ADR 0021, sections 5 and 6). The tests run with `python -m unittest` in each package's folder, in
the uv 3.11 image; the base is the commit the task started from. The governance modules were
drafted beside their tests; their first red was observed with the sink call of `send` and the
body of `forget` stubbed (no entry, nothing forgotten), which failed 20 of the 22 tests on their
assertions; the two type tests (FR-GOV9, and the first case of
`test_type_a_store_adapter_as_a_managed_store.py`) are pyright's.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT10 | Python | `python/testing/tests/contracts/test_lifecycle_cases.py` (`FR-PRT10:`) | `opaque_field_contract` as a stub returning `[]`, the generic shapes and the `opaque` keyword of the memory stores | `38e69f6b` | `assertEqual(len(names), 2)`: `0 != 2` |
| FR-PRT11 | Python | `python/governance/tests/conformance/test_audit_fixtures.py` (`FR-PRT11:`) | `send` of `lugos.governance._runtime.audit` giving the sink nothing, `forget` deleting nothing | `38e69f6b` | `assertEqual(lines, ...)` on each of the six fixtures: `[] != ['{"at":5000,"actor":"ops","tenant":"acme"…']`, and 14 acceptance and usage failures, such as FR-GOV13's `[] != [{'type': 'run.started', 'at': 7000, …}]` |

## Python `models` (T4)

The tests of `python/models/tests/`, run with `python -m unittest` in the pinned uv 3.11 image
against `lugos.models` as stubs (each port passing its inner port through, `cached_prompt_source`
returning the source, `request_json` returning `{}`): 53 of the 77 ported entries failed on their
assertions, the others being those a pass-through already meets (the prompt source contract cases,
and fallback rows where the first port answers). The base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT6 | Python | `python/models/tests/conformance/test_cache_keys.py` (`FR-PRT6:`) | `request_json` and the default key of `cached_model` (a stub returning `{}` and passing the port through) | `38e69f6b` | `assertEqual` on the request texts of "a text run with instructions": `['["scripted:text",{}]']` against the fixture's `["scripted:text",{"messages":[…` (and on each of the four scenarios) |
| FR-PRT17 | Python | `python/models/tests/test_package.py` (`FR-PRT17:`) | the usage test `test_replay_a_cached_reply.py`, set aside while the test ran | `38e69f6b` | `assertEqual` on the unused names: `['ModelCache', 'cached_model']` against `[]` |

## Rust encryption (T8b)

The encrypted wrapper, the key ring and the cipher of `lugos-governance` (ADR 0021, section 6).
The tests run with `cargo test -p lugos-governance --test <file>` in `rust/`, the script test with
`bun test` in the Bun image; the base is the commit the task started from. The red runs stubbed
the cipher (`seal` returning an envelope with an empty IV and ciphertext, `open` failing with
`store_decrypt_failed`); FR-PRT13 checks the third-party primitive, so its red was a planted
fault in the test (the tag left out of the expected ciphertext). The ported entries of the
encrypted wrapper ran red against the same stubs: FR-GOV17 (`acceptance_encrypted.rs`) on
`assert_eq!` over the failed contract cases, every case (`create: stores a new record, …
store_decrypt_failed: stub`, …) against `[]`; FR-GOV18 and FR-GOV20 on `expect("put")` at the
first approval put, the stub's `store_decrypt_failed`; FR-GOV29 (`acceptance_stores.rs`), with
the wrapper's `prune` as a stub answering `[]`, on `expect_err("rejected")` for the encrypted run
store's prune with `limit` 0; the usage test `usage_seal_stored_content_with_your_keys.rs` on
`expect("read")` at the conversation's load, and `usage_keep_your_keys_in_a_key_ring.rs`, with
`Envelope` reading any `v`, on the `assert!` that an envelope of version 2 does not read.
| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT12 | Rust | `rust/governance/tests/conformance_envelopes.rs` (`FR-PRT12:`) | `seal` and `open` of `runtime/cipher.rs` as stubs | `928febb3` | `assert_eq!` on the first sealed case opened: `None` against the fixture value `{"messages":[…],"runId":"run-1","step":1}` |
| FR-PRT13 | Rust | `rust/governance/tests/unit_cipher.rs` (`FR-PRT13:`) | the tag in the expected sealed bytes (planted fault) | `928febb3` | `assert_eq!` on `gcmEncryptExtIV256.rsp` count 0: the 16 tag bytes `[62, 93, …]` against `[]` |
| FR-PRT14 | Rust | `rust/governance/tests/acceptance_ivs.rs` (`FR-PRT14:`) | `seal` as a stub | `928febb3` | `assert_eq!` on the first IV's length: `0` against `12` |
| FR-PRT19 | Rust | `scripts/test/rust-cipher-import.test.ts` (`FR-PRT19:`) | `findCipherUse` of `scripts/lib/deps-rust.ts` as a stub finding nothing | `928febb3` | `toEqual` on the planted uses: `[]` against `["rust/core/src/domain/keys.rs line 1", "rust/governance/src/runtime/encrypted.rs line 3"]` |

## Python `encrypted` and the cipher (T5b)

`lugos.governance`'s encrypting wrappers, key ring and cipher (ADR 0021, section 6). The tests run
with `python -m unittest` from `python/governance` in the uv 3.11 image; the base is the commit the
task started from. The wrappers were drafted beside their tests; the first red was observed with
`_runtime/cipher.py` stubbed (`checked_factory` accepting any factory, `seal` returning `{}`,
`open_sealed` returning what it was given), which failed 8 of the 34 tests (4 on their assertions,
4 on the missing envelope fields: FR-GOV18, FR-GOV19, FR-PRT14 and FR-PRT16 reading `iv` or
`ct`), FR-GOV17 with 31 failed contract cases and the usage test `seal-stored-content` reading
`input='{}'`; FR-GOV29 first failed with a `KeyError` from `check_prune` of the memory stores of
`lugos.hitl` and `lugos.testing`, now `LugosConfigError`. The test cipher's own test ran red with
its GHASH multiplication stubbed to return 0.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT12 | Python | `python/governance/tests/conformance/test_envelopes.py` (`FR-PRT12:`) | `seal` and `open_sealed` of `lugos.governance._runtime.cipher` as stubs | `a0cbeb19` | `assertEqual` on the first sealed case's opened text: the envelope's own JSON text against `{"messages":[{"content":"Hello","role":"u…` |
| FR-PRT13 | Python | `python/governance/tests/unit/test_aes_gcm.py` (`FR-PRT13:`) | the GHASH multiplication of `tests/support/aes_gcm.py` (a stub returning 0) | `a0cbeb19` | `assertEqual` on `gcmEncryptExtIV256.rsp 0`: the tag `d2cd4e34…` against `3e5d486a…` |
| FR-PRT14 | Python | `python/governance/tests/acceptance/test_cipher.py` (`FR-PRT14:`) | `seal` (a stub returning `{}`) and `checked_factory` (accepting any factory) | `a0cbeb19` | `KeyError: 'iv'` reading the first sealed input's IV (no envelope was written) |
| FR-PRT16 | Python | `python/governance/tests/acceptance/test_cipher.py` (`FR-PRT16:`) | `seal` and `open_sealed` as stubs | `a0cbeb19` | `KeyError: 'ct'` reading the sealed output's ciphertext (no envelope was written) |

## Coverage registrations (T10)

The coverage of the six wave-3 packages (ADR 0021, section 2): `PY_COVERED` and `RS_COVERED` held
against the reference's `vitest.config.ts`. The test runs with `bun test
scripts/test/m18-coverage.test.ts`; the base is the commit the task started from. The lists already
held the three packages (each joined when its directory appeared, T3 to T8b), so the red was
observed with `coverageProblems` of the test as a stub returning `[]`, against its planted lists.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT18 | Python | `scripts/test/m18-coverage.test.ts` (`FR-PRT18:`) | the check of `PY_COVERED` and `PY_COVERAGE_THRESHOLDS` against `vitest.config.ts` (`coverageProblems` a stub returning `[]`) | `d479c85a` | `toEqual` on the planted Python list without `governance`: `[]` against `python/governance: not covered` |
| FR-PRT18 | Rust | `scripts/test/m18-coverage.test.ts` (`FR-PRT18:`) | the check of `RS_COVERED` and `RS_COVERAGE_THRESHOLDS` against `vitest.config.ts` (the same stub) | `d479c85a` | `toEqual` on the planted Rust registration at 80 % of regions: `[]` against `rust: branches threshold 80 % is not the reference's 85 %` (observed once the Python assertion was set aside) |

## Sealed-store interop (T9)

The sealed-store interop of ADR 0021, section 3: `scripts/interop-sealed.ts`, its lines in the
`interop` stage, and the two language writers. The test runs with `bun test
./scripts/test/interop-sealed.test.ts` in the Bun image; the base is the commit the task started
from. The red run had `scripts/interop-sealed.ts` as a stub: `sealReference` writing `{}`,
`openedText` returning `{}`, `sealedWritersOf` listing no writer, `check` printing nothing, and no
sealed line in `scripts/ci-local.sh`. The other three tests of the file ran red against the same
stub: the second on reading the stub's store (`value.runs` undefined), the third on `toEqual` over
the stage's sealed commands (`[]` against the six of `seal reference` to `check`), the fourth on
`toEqual` over the Python writer's command (`[]`). The language writers
(`python/governance/tests/conformance/test_sealed_interop.py`,
`rust/governance/tests/conformance_sealed_interop.rs`) carry the same ID and were written after.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT15 | gates | `scripts/test/interop-sealed.test.ts` (`FR-PRT15:`) | `scripts/interop-sealed.ts` as a stub and its lines in the `interop` stage | `d479c85a` | `toEqual` on the faithful planted tree's check: `[0, "", ""]` against `[0, "interop-sealed: the reference, python and rust each open the approval stores the other two sealed, with equal records", ""]` |

## Exit evidence (T11)

The wave-3 counts of the pin record and this record's completeness (ADR 0021 §2). The gate tests
run with `bun test <file>`; the base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT0 | gates | `scripts/test/pin-record-wave3.test.ts` (`FR-PRT0:`) | the wave-3 suite counts in the `meta` that `scripts/lib/pin-record.ts` captures (only waves 1 and 2) | `4c5dc1c0` | `toEqual` on the captured `meta.suite.waves`: `{"1", "2"}` against the same with `"3": { each: 2, dynamic: 1 }` |
| FR-PRT20 | gates | `scripts/test/m18-evidence.test.ts` (`FR-PRT20:`) | at exit, a header on every table of this record (the rows of eight sections, merged in T3 to T9 without one, were read as headers and skipped) and the "Checked in T11" section | `4c5dc1c0` | `toEqual` on the record's problems with M18 in exit: 17 rows missing, from `no row for FR-PRT5 (Python)` to `no row for FR-PRT17 (Python)`, and `no "Checked in T11" section`, against `[]` |

## Checked in T11

On 2026-12-07, T11 checked every row above with `scripts/test/m18-evidence.test.ts` (FR-PRT20)
with M18 in exit: each row names a criterion of M18 in a language the criterion names, a first test
that exists and carries the criterion's ID, the commit its task started from and its first failing
assertion, and every criterion has a row in each of its languages (34 pairs). Before T11 the record
held every row, but the merges of T3 to T9 had left eight tables without their header line, so
the evidence test, which reads a table by its header, skipped their rows; T11 restored the headers
and the truncated sentence of the T8a section, and changed no row.

### Test-first slips

The rows above record each criterion's first red. Five tasks wrote some code before its tests:
the section intros of T5a, T8a, T8b and T5b above say how their reds were produced, and T6's slip
is disclosed here first. The rows are not rewritten:

- **T5a** (Python generic shapes and governance): the governance modules were drafted beside their
  tests; the first red was produced afterwards, with the sink call of `send` and the body of
  `forget` stubbed (20 of 22 tests failed on their assertions). The generic shapes and
  `opaque_field_contract` were driven by their stub as recorded.
- **T8a** (Rust generic shapes and `lugos-governance`): the crate's runtime was drafted before its
  tests ran; the reds were produced by stubbing `AuditOptions::send` and `forget`, and `scoped`
  dropping its scope for the store contracts (section "Governance in Rust").
- **T8b** (Rust `encrypted`): the wrapper and cipher were drafted before the tests ran; the reds were
  produced by stubbing `seal` and `open`, and FR-PRT13, which checks a third-party primitive, by a
  planted fault in the test.
- **T5b** (Python `encrypted`): the wrappers were drafted beside their tests; the red was produced
  with `_runtime/cipher.py` stubbed (8 of 34 tests, FR-GOV17's 31 contract cases and one usage
  test), and the test cipher's own test with its GHASH multiplication stubbed.
- **T6** (Rust `lugos-context`): one test was added after the code it covers, to reach the coverage
  threshold; it was not observed red.

T9's language writers (`test_sealed_interop.py`, `conformance_sealed_interop.rs`) were written after
`scripts/interop-sealed.ts`'s red, as its row says. Each slip concerns code under a criterion whose
first test is recorded red above, by restoring a stub; no criterion lacks a red.

## Judgment corrections

The independent judgment of M18 (T12) at `8bdce0c4` found one blocking defect (J-1) and nine
others (N-1 to N-12). Each correction below started from that commit with its test, run against
the unchanged code. N-1 and N-2 were observed red too, but their fix takes `lugos-models` to 658
non-test lines, above its tripwire of 640, so it was held for the maintainer, who raised the
tripwire to 670 (decisions, 7 Dec, "Maintainer: M18 judgment: Rust models tripwire 670"); their
rows below start from `aa2dda72`, the commit holding that decision. The window then reopened for
`parity-wave3.test.ts` (the tripwire literal) and `m18-evidence.test.ts`, whose window check
accepted only T-tasks on the eleven gate tests (decisions, 7 Dec, "Maintainer: M18 judgment:
m18-evidence amended through the window"). N-4 is a README sentence and N-7 keeps the reference's behaviour (decisions,
"(agent) M18 judgment corrections"); neither has a test that could fail first.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRT6 | Python | `python/models/tests/unit/test_late_acquire.py` (`FR-PRT6:`) | J-1: `rate_limited` checked the signal and called the port before the `try` whose `finally` releases | `8bdce0c4` | `assertEqual` on the releases of a limiter whose `acquire` settles after the abort: `[]` against `['release']` |
| FR-PRT14 | Python | `python/governance/tests/unit/test_cipher_checks.py` (`FR-PRT14:`) | N-5: the factory check sealed the known-answer vector but never opened it | `8bdce0c4` | `assertRaises(LugosError)` on `encrypted` with a factory whose `decrypt` skips the tag: `LugosError not raised` |
| FR-PRT14 | Python | `python/governance/tests/unit/test_cipher_checks.py` (`FR-PRT14:`) | N-6: the key check read only `len(key)`, so a 32-character text passed it | `8bdce0c4` | `assertRaises(LugosError)` on sealing with a text key: the test cipher's key expansion raised `TypeError: list indices must be integers or slices, not str` instead of `config_invalid` |
| FR-PRT12 | Python | `python/governance/tests/unit/test_cipher_checks.py` (`FR-PRT12:`) | N-8: the plaintext was decoded without dropping a leading byte order mark, as `TextDecoder` does | `8bdce0c4` | `assertEqual` on the opened value: opening raised `store_decrypt_failed` instead of returning `{'a': 'é'}` |
| FR-PRT16 | Python | `python/governance/tests/unit/test_cipher_checks.py` (`FR-PRT16:`) | N-8: `envelope_of` read an envelope text holding `NaN` or `Infinity`, which `JSON.parse` refuses | `8bdce0c4` | `assertRaises(LugosError)` on opening the envelope text with `"x":NaN`: `LugosError not raised` |
| FR-PRT8 | Rust | `rust/models/tests/unit_settling_flight.rs` (`FR-PRT8:`) | N-3: a settling source call let its flight go before caching its prompt | `8bdce0c4` | `assert_eq!` on the source calls after a fetch that starts between the two steps: `2` against `1` |
| FR-PRT15 | gates | `scripts/test/interop-sealed-exit.test.ts` (`FR-PRT15:`) | N-9: `check` skipped a language whose writer is missing whatever M18's status | `8bdce0c4` | `toEqual` on the exit code and output with M18 in exit and no writer: `[0, "interop-sealed: no python writer in the tree yet; nothing to open…"]` against `[1, '']` |
| FR-PRT8 | Rust | `rust/models/tests/unit_queue_drivers.rs` (`FR-PRT8:`) | N-1: two tasks driving `refresh()` at once, the one that did not poll the running set was never woken | `aa2dda72` | `assert_eq!` on the drivers that completed: `1` against `2` |
| FR-PRT7 | Rust | `rust/models/tests/unit_queue_drivers.rs` (`FR-PRT7:`) | N-1: two tasks driving `flush()` at once, the same | `aa2dda72` | `assert_eq!` on the drivers that completed: `1` against `2` |
| FR-PRT8 | Rust | `rust/models/tests/unit_queue_drivers.rs` (`FR-PRT8:`) | N-2: a revalidation that queues work while the queue's lock is held by the driver polling it | `aa2dda72` | `assert!` that `refresh()` completes within 10 s on its thread: the time limit passed |
| FR-PRT0 | gates | `scripts/test/m18-evidence.test.ts` (`FR-PRT0:`) | The window check refused the judgment's corrections (a task other than `M18 T<n>`, a gate test outside ADR 0021 §2's eleven) | `49608691` | `toEqual([])` on `windowProblems` of the real window: four problems, `not a pinned gate test ADR 0021 §2 names` and `not an M18 task` for each of the two listed files |
| FR-PRT0 | gates | `scripts/test/m18-evidence.test.ts` (`FR-PRT0:`) | N-14: a judgment correction was accepted under any maintainer's row, not only a "Maintainer: M18 judgment:" row | `f56ef281` | `toEqual` on `windowProblems` of a planted window holding a judgment correction under "Maintainer: M18 approved": the expected problem was missing |

The follow-ups of the re-judgment at `e68741d7` (`lugos-gw4.15`) started from `35e2cd20`. N-14 is
the last row above. N-13 and N-15 concern the crate-private queue behind `flush()` and `refresh()`,
so their tests are in `rust/models/src/runtime/tests.rs` (`Ports: none`, no criterion ID):
`queued_work_driving_its_own_queue_does_not_block` failed with `Err(Timeout)` against `Ok(true)`
(queued work driving its own queue deadlocked in `drain()`), and `a_driver_polled_again_is_woken_once`
failed with `2` against `1` (one waker per poll).
