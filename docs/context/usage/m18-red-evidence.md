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
