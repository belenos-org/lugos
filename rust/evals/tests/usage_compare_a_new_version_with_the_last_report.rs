// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/compare-a-new-version-with-the-last-report.test.ts
//!
//! Task: compare the golden-set report of a new version with the last one, case by case, before
//! deciding whether it is better.

mod support;

use futures::executor::block_on;
use lugos_evals::{
    CompareOptions, EvalCase, Expected, GoldenSet, ReportComparison, RunEvents, ScorerComparison,
    Unpaired, compare_reports, exact_match, format_comparison, run_golden_set,
};
use lugos_testing::seeded_random;
use serde_json::json;
use support::{event, replayed};

fn cases() -> Vec<EvalCase> {
    ["refunds", "hours", "shipping", "returns"]
        .iter()
        .map(|id| {
            let mut case = EvalCase::new(*id);
            let output = Some(json!(format!("answer to {id}")));
            case.expected = Some(Expected { output, ..Expected::default() });
            case
        })
        .collect()
}

// Each version's answers, as recorded runs: the new one fixes "hours" and breaks nothing.
fn run(
    wrong: &'static [&'static str],
) -> impl Fn(&EvalCase, u64) -> Result<RunEvents, lugos_core::LugosError> {
    move |case, _trial| {
        let output = if wrong.contains(&case.id.as_str()) {
            "I do not know.".to_owned()
        } else {
            format!("answer to {}", case.id)
        };
        replayed(vec![
            event(
                json!({ "type": "run.started", "runId": format!("run-{}", case.id), "agent": "help-desk" }),
            ),
            event(json!({ "type": "run.finished", "stopReason": "end", "output": output })),
        ])
    }
}

/// given the reports of two versions, when compareReports pairs their cases, then it gives the
/// mean difference, the cases that improved or regressed, a sign-test p-value and, with a seeded
/// random source, a bootstrap interval
#[test]
fn two_reports_compare_case_by_case() {
    let last = block_on(run_golden_set(&GoldenSet::new(
        cases(),
        run(&["hours", "returns"]),
        vec![exact_match()],
    )))
    .expect("the set runs");
    let next =
        block_on(run_golden_set(&GoldenSet::new(cases(), run(&["returns"]), vec![exact_match()])))
            .expect("the set runs");

    // The resample count is the application's choice, like the random source.
    let mut random = seeded_random(7);
    let mut options = CompareOptions::default();
    options.random = Some(Box::new(move || random.next_float()));
    options.resamples = Some(1000);
    let comparison: ReportComparison = compare_reports(&last, &next, options).expect("comparable");

    let exact: &ScorerComparison = &comparison.scorers["exactMatch"];
    assert_eq!(exact.pairs, 4);
    assert_eq!(exact.mean_difference, Some(0.25));
    assert_eq!(exact.improved, ["hours"]);
    assert!(exact.regressed.is_empty());
    // One discordant case is no evidence: the sign test says so.
    assert_eq!(exact.sign_test_p, 1.0);
    assert!(exact.interval.expect("an interval")[0] <= 0.25);
    let unpaired: &Unpaired = &comparison.unpaired.cases;
    assert_eq!(*unpaired, Unpaired::default());
    // The same report pair gives the same Markdown, ready for a pull request comment.
    assert!(format_comparison(&comparison).contains("| exactMatch | 4 | 0.250 | 1 | 0 | 1.0000 |"));
}
