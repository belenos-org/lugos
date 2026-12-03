---
"@lugos/evals": minor
---

Cases from production runs and a trajectory scorer (M11, ADR 0014).

- `caseFromRun({ id, input, events })` or `caseFromRun({ record, id? })` turns a run that ended with stop reason `end` into a case: its input, `expected.output` and `expected.trajectory` (the tool calls the model asked for, in order; arguments that are not JSON stay `{ name, raw }`). Any other end throws `LugosConfigError`. The system message is never copied.
- `formatCases(cases)` writes JSONL that `readCases` reads back.
- `trajectoryMatch({ order, args?, tools? })` scores the run's tool calls against `case.expected.trajectory`: orders `same`, `anyOrder`, `includes` and `onlyExpected` over multisets, argument modes `exact`, `ignore` and `partial`, and per-tool overrides. A case without an expected trajectory is not scored, with code `not_applicable`.
- `EvalCase` gains `expected?: { output?, trajectory? }`. `ScoreResult` gains optional `explanation`, `label` and `usage`, and its not-scored branch an optional `code`. With no new option the report is unchanged.

**Upgrading from 0.9:** `readCases` now checks a line's `expected` field: it must be an object `{ output?, trajectory? }`, with `trajectory` a list of `{ name, input }` or `{ name, raw }` entries, else the line throws `LugosConfigError`. A dataset that used `expected` for its own value, such as an expected answer as a string, moves it to `expected.output`.
