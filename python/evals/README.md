# lugos-evals (Python)

> **Status: pre-alpha.** Milestone M15, wave 2. The Python implementation of [`@lugos/evals`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/evals/README.md).

**Usage tests:** [python/evals/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/evals/tests/usage), one complete offline program per task (run a golden set and read its report, read a golden set from JSONL, render a report as Markdown, gate CI on thresholds, measure a flaky agent over several trials, score answers against the expected output, score the tool calls of a run, score abstention, validate structured output, write a scorer of your own, grade answers with a judge model, compare two versions with a pairwise judge, compare a new version with the last report, score production runs in the background, keep scores as feedback records, check that citations were retrieved, forbid sources, turn a production run into a regression case).

## Purpose

Deterministic scorers for agent runs and golden-set reports. A dataset is JSONL text the application versions with its code; a report renders as the same Markdown for the same scores; thresholds, comparisons and feedback records are plain values the caller acts on.

## Install

```sh
pip install lugos-evals lugos-core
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

A golden set runs each case through the caller's `run` function (an agent's run, or recorded events) and scores it:

```python runnable
import asyncio

from lugos.core import RunFinished, RunStarted
from lugos.evals import EvalCase, Expected, exact_match, run_golden_set


def recorded(case, trial):
    return [
        RunStarted(run_id=f"run-{case.id}", agent="help-desk"),
        RunFinished(stop_reason="end", output="Within 14 days."),
    ]


cases = [EvalCase(id="refunds", expected=Expected(output="Within 14 days."))]
report = asyncio.run(run_golden_set(cases=cases, run=recorded, scorers=[exact_match()]))
assert report.scorers["exactMatch"].mean == 1
```

## API surface

Everything public is listed in `lugos.evals.__all__`; the snapshot is [python/api/evals.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/evals.pyi).

- `read_cases(text)` and `format_cases(cases)`: JSONL datasets, written as the reference writes them, byte for byte. `JsonCase.fields` keeps every member of a line.
- `format_report(report)`, `report_to_json(report)`, `report_from_json(value)`: the Markdown and JSON forms of a `GoldenSetReport`.
- `check_thresholds(report, thresholds)`, `compare_reports(base, candidate, *, random, resamples, level)`, `format_comparison(comparison)`, `agreement(pairs)`.
- `feedback_from(*, run_id, scores, clock, link)` and `format_feedback(records)`: one record per scorer of a run.
- `case_from_run(*, id, input, events)` or `case_from_run(*, record, id)`: a regression case from a run that ended with `end`; its `input` is a `RunInput`, a string or the run's parts (an input of text parts only becomes their joined text). A judge shows an image or file part as `[image image/png]` or `[file application/pdf report.pdf]`, never its data or URL, and a `content` tool result gives no passage.
- Data, frozen dataclasses: `EvalCase`, `Expected`, `TrajectoryEntry`, `JsonCase`, `RunCase`; `Scored` and `NotScored` (a `ScoreResult`, its `NotScoredCode`); `ScoredRun`, `ScorerInput`, `Passage`; `GoldenSetReport`, `CaseScores`, `TrialScores`, `TrialStats`, `ScorerSummary`, `SuiteStats`; `ThresholdCheck`; `ReportComparison`, `ScorerComparison`, `Unpaired`; `LabelPair`, `Agreement`; `Feedback`, `FeedbackLink`. Aliases: `TrajectoryOrder`, `ArgsMode`, `ArgsRule`, `CitedAccessor`, `Forbidden`.
- `run_golden_set(*, cases, run, scorers, summary_scorers, trials, pass_at, concurrency, run_ids)`: runs each case `trials` times, at most `concurrency` at once, and returns its `GoldenSetReport`; a scorer that raises gives `scorer_failed`, a `LugosConfigError` fails the set.
- `define_scorer(*, name, score)` and `define_summary_scorer(*, name, score)`: a `Scorer` scores one `ScorerInput`, a `SummaryScorer` every run (`SummaryInput`), as `Scored` or `NotScored`, never 0 for a run it cannot judge; an empty name or a score outside [0, 1] raises `LugosConfigError`.
- Built-in scorers: `exact_match`, `includes`, `json_match(*, ignore)`, `regex_match` (Python's `re` dialect, divergence D-24), `embedding_similarity(*, embedder)`, `schema_valid(validate)`, `trajectory_match`, `abstained_correctly`, `citations_in_context`, `no_forbidden_source`.
- Judges on the caller's model: `judge_scorer(options, *, scale, trajectory)`, `pairwise_judge(options)` (a `PairwiseCompare` of a `PairwiseInput`, giving `PairwiseVerdicts` or `NotScored`) and `pairwise_scorer(compare, baseline_of)`; `JudgeOptions`, `JudgeScale`, `PairwiseVerdict`, `PairwiseResult`.
- `scored_agent(agent, *, scorers, sample, sink, clock, link, max_pending, on_error, on_drop)`: a `ScoredAgent` that scores sampled runs off the hot path; `flush()` waits for the scorings pending. `agent` is any core `RunnableAgent`, such as a traced, audited or scored agent.

## Non-goals

- No file system, no default provider, no network call of its own and no telemetry.
- No policy: what to do with a failed threshold or a regression is the application's.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/evals/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/evals/LICENSE.fr)).
