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
