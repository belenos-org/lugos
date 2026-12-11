# lugos-evals

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/evals` (milestone M15, wave 2).

## Purpose

`lugos-evals` scores agent runs deterministically and reports on golden sets: `run_golden_set` runs each case of a golden set (with trials, `pass_at` and a bound on the runs in flight) and scores it with scorers of the caller's (`define_scorer`, `define_summary_scorer`), the heuristics (`exact_match`, `includes`, `json_match`, `regex_match`, `embedding_similarity` on the caller's embedder), `schema_valid`, and judges on the caller's model (`judge_scorer`, `pairwise_judge`, `pairwise_scorer`); `scored_agent` scores a sample of production runs, its scorings run when the caller drives `flush()`; `read_cases` and `format_cases` read and write a dataset as JSONL, `format_report` renders a report as Markdown, `check_thresholds` gates CI on scorer means, `compare_reports` compares two versions with a sign test and a bootstrap interval, `agreement` measures a judge against humans, `feedback_from` turns scores into feedback records, `case_from_run` keeps a good run as a regression case, and `trajectory_match`, `citations_in_context`, `no_forbidden_source` and `abstained_correctly` score a run's tool calls, citations, sources and abstention. A run that cannot be scored is reported as not scored, never as 0. The crate touches no file system and has no executor: the caller reads and writes the files and drives the futures. `regex_match` reads patterns with the `regex` crate, whose dialect is not ECMAScript's: a pattern outside their common subset may match differently or be refused (divergence D-14).

## Install

On crates.io: `cargo add lugos-evals`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::{StreamExt, executor::block_on, stream};
use lugos_evals::{GoldenSet, exact_match, format_report, read_cases, run_golden_set};

let cases = read_cases("{\"id\":\"refund-delay\",\"expected\":{\"output\":\"14 days\"}}\n")?;
assert_eq!(cases[0].id, "refund-delay");

// Recorded events stand in for `agent.run(...)`, the usual run of a case.
let events = vec![
    serde_json::from_str(r#"{"type":"run.started","runId":"run-1","agent":"help-desk"}"#)?,
    serde_json::from_str(r#"{"type":"run.finished","stopReason":"end","output":"14 days"}"#)?,
];
let run = move |_: &lugos_evals::EvalCase, _trial: u64| Ok(stream::iter(events.clone()).boxed());
let report = block_on(run_golden_set(&GoldenSet::new(cases, run, vec![exact_match()])))?;
assert!(format_report(&report).contains("| exactMatch | 1.000 | 1 | 0 |"));
# Ok::<(), Box<dyn std::error::Error>>(())
```

## API surface

The whole surface, one line per item, is [`rust/api/evals.txt`](../api/evals.txt). In short:

| Item | What it is |
|---|---|
| `read_cases(text)`, `format_cases(cases)` | A JSONL dataset of `EvalCase`s (`Expected`, `TrajectoryEntry`), read and written as the reference writes them |
| `run_golden_set(&GoldenSet)` | Runs each case `trials` times, at most `concurrency` at once, and returns a `GoldenSetReport` (`CaseScores`, `TrialScores`, `TrialStats`, `ScorerSummary`, `SuiteStats`); `GoldenSet::new(cases, run, scorers)` takes the caller's `RunFn`, which gives a run's `RunEvents` |
| `define_scorer(name, score)`, `define_summary_scorer(name, score)` | A `Scorer` scores one `ScorerInput` (a `ScoredRun`), a `SummaryScorer` every run (`SummaryInput`); each gives a `ScoreResult`, scored or not scored with a `NotScoredCode`, never 0 for a run it cannot judge |
| `exact_match()`, `includes()`, `json_match(ignore)`, `regex_match()`, `embedding_similarity(embedder)`, `schema_valid(check)` | The heuristic scorers; `regex_match` uses the `regex` crate's dialect (D-14) |
| `trajectory_match(TrajectoryOptions)`, `citations_in_context(CitationsOptions)`, `no_forbidden_source(ForbiddenSourceOptions)`, `abstained_correctly(accessor)` | Scorers of a run's tool calls, citations (`Passage`), sources and abstention |
| `judge_scorer(JudgeOptions, JudgeScale, trajectory)`, `pairwise_judge(JudgeOptions)`, `pairwise_scorer(compare, baseline_of)` | Judges on the caller's model; a `PairwiseCompare` of a `PairwiseInput` gives a `PairwiseResult` of `PairwiseVerdict`s |
| `scored_agent(agent, OnlineOptions)` | A `ScoredAgent` whose runs (`ScoredRunHandle`) are unchanged and whose sampled ended runs are queued for scoring; `ScoredAgent::flush()` runs the queued scorings and sends their records to the sink |
| `format_report(report)`, `check_thresholds(report, thresholds)` | The Markdown report, and a `ThresholdCheck` per scorer mean |
| `compare_reports(base, candidate, CompareOptions)`, `format_comparison(comparison)` | A `ReportComparison` (`ScorerComparison`, `Unpaired`) with a sign test and a bootstrap interval drawn from the caller's `RandomSource` |
| `agreement(pairs)` | The `Agreement` of a judge with humans over `LabelPair`s |
| `feedback_from(run_id, scores, clock, link)`, `format_feedback(records)` | One `Feedback` record per scorer of a run, linked by a `FeedbackLink` |
| `case_from_run(RunSource)` | A `RunCase`: a regression case from a run that ended with `end`, from `RunSource::Events { id, input: &RunInput, events }` or `RunSource::Record { record, id }` |

**Images and files.** A `RunCase`'s `input` is a `RunInput`: an input of text parts only is their joined text (`RunInput::Text`), as before, and one with an image or a file keeps its parts, URLs included, so a case file holds what the run sent. A judge shows the model an image or file part as `[image image/png]` or `[file application/pdf report.pdf]`, never its data or URL, and a tool result of kind `content` gives no passage. `ScoredAgent::run` takes `impl Into<RunInput>`, as core's `Agent::run` does. Breaking since 0.1.1: `RunCase::input` was a `String` and `RunCase` no longer implements `Default` (build it with its three fields), and `RunSource::Events` takes `input: &RunInput` (`&RunInput::from("text")` for a text).

**Flush the scored agent.** A future runs only while it is polled, and lugos chooses no executor, so `scored_agent` queues the scoring of each sampled run and scores it only when the caller drives `ScoredAgent::flush()`, for example on a task of its own executor or at shutdown. A scored agent that is never flushed scores nothing (divergence D-15). At most `max_pending` scorings (64 by default) are pending; beyond that, a run is dropped and reported to `on_drop`.

## Non-goals

- No file system, no executor, no default provider, no network call of its own and no telemetry: the caller reads and writes the files and drives the futures.
- No policy: what to do with a failed threshold or a regression is the application's.
- No scoring in the background: scorings run only inside `flush()`.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
