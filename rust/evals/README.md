# lugos-evals

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/evals` (milestone M15, wave 2), in progress: the domain is here; `run_golden_set`, the heuristics, the judges and online scoring come next.

## Purpose

`lugos-evals` scores agent runs deterministically and reports on golden sets: `read_cases` and `format_cases` read and write a dataset as JSONL, `format_report` renders a report as Markdown, `check_thresholds` gates CI on scorer means, `compare_reports` compares two versions with a sign test and a bootstrap interval, `agreement` measures a judge against humans, `feedback_from` turns scores into feedback records, `case_from_run` keeps a good run as a regression case, and `trajectory_match`, `citations_in_context`, `no_forbidden_source` and `abstained_correctly` score a run's tool calls, citations, sources and abstention. A run that cannot be scored is reported as not scored, never as 0. The crate touches no file system: the caller reads and writes the files.

## Install

Not published yet, and the crate names are working names (TBD). Once published: `cargo add lugos-evals`. Until then, depend on it by path from this repository.

## Example

```rust
use lugos_evals::{format_report, read_cases, GoldenSetReport};

let cases = read_cases("{\"id\":\"refund-delay\",\"expected\":{\"output\":\"14 days\"}}\n")?;
assert_eq!(cases[0].id, "refund-delay");

let report: GoldenSetReport = serde_json::from_str(
    r#"{"cases":1,"scorers":{"exactMatch":{"mean":1,"scored":1,"notScored":0}},
        "results":[{"caseId":"refund-delay","scores":{"exactMatch":{"score":1}}}]}"#,
)?;
assert!(format_report(&report).contains("| exactMatch | 1.000 | 1 | 0 |"));
# Ok::<(), Box<dyn std::error::Error>>(())
```

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
