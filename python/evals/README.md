# lugos-evals (Python)

> **Status: pre-alpha, not published.** Milestone M15, wave 2. The Python implementation of [`@lugos/evals`](../../packages/evals/README.md); the golden-set runner, the heuristics, the judges and online scoring come with the next task (T20c2).

**Usage tests:** [python/evals/tests/usage/](tests/usage), one complete offline program per task (read a golden set from JSONL, render a report as Markdown, gate CI on thresholds, keep scores as feedback records, check that citations were retrieved, forbid sources, turn a production run into a regression case).

## Purpose

Deterministic scorers for agent runs and golden-set reports. A dataset is JSONL text the application versions with its code; a report renders as the same Markdown for the same scores; thresholds, comparisons and feedback records are plain values the caller acts on.

## Install

Not published yet; the distribution names are working names, TBD. Once published:

```sh
pip install lugos-evals lugos-core  # names TBD, not published
```

It needs Python 3.11 or later and depends on `lugos-core` only. It touches no file system and makes no network call: the caller reads and writes the files.

## Example

```python runnable
from lugos.evals import check_thresholds, format_report, read_cases, report_from_json

cases = read_cases('{"id":"refunds","expected":{"output":"Within 14 days."}}\n')
assert cases[0].id == "refunds"

report = report_from_json(
    {
        "cases": 1,
        "scorers": {"exactMatch": {"mean": 1, "scored": 1, "notScored": 0}},
        "results": [{"caseId": "refunds", "scores": {"exactMatch": {"score": 1}}}],
    }
)
print(format_report(report))
assert all(check.passed for check in check_thresholds(report, {"exactMatch": 0.9}))
```

## API surface

Everything public is listed in `lugos.evals.__all__`; the snapshot is [api/python/evals.pyi](../../api/python/evals.pyi).

- `read_cases(text)` and `format_cases(cases)`: JSONL datasets, written as the reference writes them, byte for byte. `JsonCase.fields` keeps every member of a line.
- `format_report(report)`, `report_to_json(report)`, `report_from_json(value)`: the Markdown and JSON forms of a `GoldenSetReport`.
- `check_thresholds(report, thresholds)`, `compare_reports(base, candidate, *, random, resamples, level)`, `format_comparison(comparison)`, `agreement(pairs)`.
- `feedback_from(*, run_id, scores, clock, link)` and `format_feedback(records)`: one record per scorer of a run.
- `case_from_run(*, id, input, events)` or `case_from_run(*, record, id)`: a regression case from a run that ended with `end`.
- Data, frozen dataclasses: `EvalCase`, `Expected`, `TrajectoryEntry`, `JsonCase`, `RunCase`; `Scored` and `NotScored` (a `ScoreResult`, its `NotScoredCode`); `ScoredRun`, `ScorerInput`, `Passage`; `GoldenSetReport`, `CaseScores`, `TrialScores`, `TrialStats`, `ScorerSummary`, `SuiteStats`; `ThresholdCheck`; `ReportComparison`, `ScorerComparison`, `Unpaired`; `LabelPair`, `Agreement`; `Feedback`, `FeedbackLink`. Aliases: `TrajectoryOrder`, `ArgsMode`, `ArgsRule`, `CitedAccessor`, `Forbidden`.
- `trajectory_match`, `abstained_correctly`, `citations_in_context`, `no_forbidden_source`: built-in scorers; a `Scorer` scores one `ScorerInput` as `Scored` or `NotScored`, never 0 for a run it cannot judge.

## Non-goals

- No file system, no default provider, no network call of its own and no telemetry.
- No policy: what to do with a failed threshold or a regression is the application's.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](LICENSE), [LICENSE.fr](LICENSE.fr)).
