# lugos-evals

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/evals` (milestone M15, wave 2).

## Purpose

`lugos-evals` scores agent runs deterministically and reports on golden sets: `run_golden_set` runs each case of a golden set (with trials, `pass_at` and a bound on the runs in flight) and scores it with scorers of the caller's (`define_scorer`, `define_summary_scorer`), the heuristics (`exact_match`, `includes`, `json_match`, `regex_match`, `embedding_similarity` on the caller's embedder), `schema_valid`, and judges on the caller's model (`judge_scorer`, `pairwise_judge`, `pairwise_scorer`); `scored_agent` scores a sample of production runs, its scorings run when the caller drives `flush()`; `read_cases` and `format_cases` read and write a dataset as JSONL, `format_report` renders a report as Markdown, `check_thresholds` gates CI on scorer means, `compare_reports` compares two versions with a sign test and a bootstrap interval, `agreement` measures a judge against humans, `feedback_from` turns scores into feedback records, `case_from_run` keeps a good run as a regression case, and `trajectory_match`, `citations_in_context`, `no_forbidden_source` and `abstained_correctly` score a run's tool calls, citations, sources and abstention. A run that cannot be scored is reported as not scored, never as 0. The crate touches no file system and has no executor: the caller reads and writes the files and drives the futures. `regex_match` reads patterns with the `regex` crate, whose dialect is not ECMAScript's: a pattern outside their common subset may match differently or be refused (divergence D-14).

## Install

Not published yet, and the crate names are working names (TBD). Once published: `cargo add lugos-evals`. Until then, depend on it by path from this repository.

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

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
