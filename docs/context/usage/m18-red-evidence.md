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
