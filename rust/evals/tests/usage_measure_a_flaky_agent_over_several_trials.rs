// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/measure-a-flaky-agent-over-several-trials.test.ts
//!
//! Task: run each case several times, because a model's answers vary, and read how often each
//! case passes, which cases are flaky, and the suite's pass@k and pass^k.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{LugosError, RunOptions};
use lugos_evals::{
    EvalCase, Expected, GoldenSet, RunEvents, ScoreResult, SuiteStats, TrialScores, TrialStats,
    exact_match, run_golden_set,
};
use serde_json::json;
use support::replying;

fn question(id: &str, input: &str, expected: &str) -> EvalCase {
    let mut case = EvalCase::new(id);
    case.fields.insert("input".to_owned(), json!(input));
    case.expected = Some(Expected { output: Some(json!(expected)), ..Expected::default() });
    case
}

// Each run gets a fresh agent: concurrent runs must not share one scripted model. The scripted
// model answers right on some trials only: the variation a real model shows.
fn run_case(case: &EvalCase, trial: u64) -> Result<RunEvents, LugosError> {
    let answer = match (case.id.as_str(), trial % 2) {
        ("refunds", _) => "Within 14 days.",
        (_, 0) => "At 9.",
        _ => "At 10.",
    };
    let input = case.fields["input"].as_str().unwrap_or_default().to_owned();
    let agent = replying(answer, None, &format!("{}-{trial}-", case.id), 1);
    Ok(agent.run(input, RunOptions::default())?.boxed())
}

/// given 4 trials per case run 4 at a time, when runGoldenSet runs, then each case gets its
/// trials and statistics, a flaky case is flagged, and the suite gives pass@k and pass^k
#[test]
fn trials_flag_a_flaky_case_and_give_pass_at_k() {
    let cases = vec![
        question("refunds", "When are refunds paid?", "Within 14 days."),
        question("hours", "When do you open?", "At 9."),
    ];
    let mut set = GoldenSet::new(cases, run_case, vec![exact_match()]);
    set.trials = Some(4);
    set.concurrency = 4;

    let report = block_on(run_golden_set(&set)).expect("the set runs");

    let (refunds, hours) = (&report.results[0], &report.results[1]);
    let trials: &[TrialScores] = hours.trials.as_deref().expect("trials");
    let scores: Vec<&ScoreResult> =
        trials.iter().map(|trial| &trial.scores["exactMatch"]).collect();
    let (one, zero) = (ScoreResult::scored(1.0), ScoreResult::scored(0.0));
    assert_eq!(scores, [&one, &zero, &one, &zero]);
    let stable: &TrialStats = &refunds.stats.as_ref().expect("stats")["exactMatch"];
    assert_eq!(
        *stable,
        TrialStats { n: 4, passes: 4, mean: Some(1.0), variance: Some(0.0), flaky: false }
    );
    let flaky = &hours.stats.as_ref().expect("stats")["exactMatch"];
    assert_eq!((flaky.passes, flaky.mean, flaky.flaky), (2, Some(0.5), true));
    // The case score is the mean of its trials.
    assert_eq!(hours.scores["exactMatch"], ScoreResult::scored(0.5));

    let suite: &SuiteStats = &report.suite.as_ref().expect("a suite")["exactMatch"];
    assert_eq!(suite.mean, Some(0.75));
    // pass@k: at least one of k trials passes; pass^k: all k trials pass. Index k − 1.
    assert_eq!(suite.pass_at_k[0], Some(0.75));
    let close =
        |value: Option<f64>, expected: f64| (value.expect("a value") - expected).abs() < 5e-13;
    assert!(close(suite.pass_at_k[1], (1.0 + 5.0 / 6.0) / 2.0));
    assert!(close(suite.pass_hat_k[1], (1.0 + 1.0 / 6.0) / 2.0));
    // With several trials per case, outcomes are correlated: no Wilson interval.
    assert_eq!(suite.wilson, None);
}
