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
