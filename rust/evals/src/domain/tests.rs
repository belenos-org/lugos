// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Unit tests of the pure layer's crate-private parts and edge paths, against the reference values
//! of ADR 0014, section 7 and the reference's fixtures.

use super::agreement::{LabelPair, agreement};
use lugos_core::ErrorCode;

fn pair(id: &str, judge: &str, human: &str) -> LabelPair {
    LabelPair { id: id.to_owned(), judge: judge.to_owned(), human: human.to_owned() }
}

/// The 2x2 table of ADR 0014 gives 0.7 and 0.4; a chance agreement of 1 leaves kappa undefined;
/// a repeated id and an empty list are refused.
#[test]
fn agreement_follows_the_reference_values_and_refuses_bad_input() {
    let cells = [("yes", "yes", 20), ("yes", "no", 5), ("no", "yes", 10), ("no", "no", 15)];
    let pairs: Vec<LabelPair> = cells
        .iter()
        .flat_map(|(judge, human, count)| {
            (0..*count).map(move |index| pair(&format!("{judge}-{human}-{index}"), judge, human))
        })
        .collect();

    let result = agreement(&pairs).expect("distinct ids");

    assert!((result.agreement - 0.7).abs() < 5e-13);
    assert!((result.kappa.expect("a kappa") - 0.4).abs() < 5e-13);
    let same = agreement(&[pair("a", "yes", "yes"), pair("b", "yes", "yes")]).expect("ids");
    assert_eq!((same.agreement, same.kappa), (1.0, None));
    let twice = agreement(&[pair("a", "yes", "yes"), pair("a", "no", "yes")]);
    let error = twice.expect_err("a repeated id");
    assert_eq!(
        (error.code, error.message.as_str()),
        (ErrorCode::ConfigInvalid, "pair a appears twice")
    );
    let none = agreement(&[]).expect_err("no pair");
    assert_eq!(none.message, "agreement needs at least one pair");
}

use super::report::{GoldenSetReport, TrialStats, build_report};
use super::stats::{suite_stats, trial_stats};

fn close(actual: Option<f64>, expected: f64, within: f64) {
    let actual = actual.expect("a value");
    assert!((actual - expected).abs() < within, "{actual} is not close to {expected}");
}

/// The fixture of a golden set run with trials: its report, which the reference's statistics wrote.
fn trials_report() -> GoldenSetReport {
    let path = format!(
        "{}/../../conformance/fixtures/evals/trials/report.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let holder: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
    serde_json::from_str(holder["report"].as_str().expect("text")).expect("a report")
}

/// Per case: n, passes, mean, sample variance and flakiness over the scored trials, with the
/// reference values of ADR 0014 §7 (scores 1, 0, 1, 1: mean 0.75, variance 0.25) and none scored.
#[test]
fn trial_statistics_follow_the_reference_values() {
    assert_eq!(
        trial_stats(&[1.0, 0.0, 1.0, 1.0], 1.0),
        TrialStats { n: 4, passes: 3, mean: Some(0.75), variance: Some(0.25), flaky: true }
    );
    assert_eq!(
        trial_stats(&[], 1.0),
        TrialStats { n: 0, passes: 0, mean: None, variance: None, flaky: false }
    );
    assert_eq!(trial_stats(&[0.5], 0.5).variance, None);
}

/// pass@2 = 0.7 and pass^2 = 0.1 for 2 passes in 5; the standard error of the means 1, 0.5 and 0
/// is 0.288675; the Wilson interval of 8 in 10 is [0.4902, 0.9433], given only with one trial;
/// pass@k is `None` where no case has k scored trials (ADR 0014 §7).
#[test]
fn suite_statistics_follow_the_reference_values() {
    let two_of_five = trial_stats(&[1.0, 1.0, 0.0, 0.0, 0.0], 1.0);
    let suite = suite_stats(&[two_of_five], 5);
    close(suite.pass_at_k[1], 0.7, 5e-13);
    close(suite.pass_hat_k[1], 0.1, 5e-13);
    assert_eq!((suite.pass_at_k.len(), suite.wilson), (5, None));

    let cases = [[1.0, 1.0], [1.0, 0.0], [0.0, 0.0]].map(|scores| trial_stats(&scores, 1.0));
    let spread = suite_stats(&cases, 2);
    close(spread.mean, 0.5, 5e-13);
    close(spread.standard_error, 0.288_675, 5e-7);

    let ten: Vec<TrialStats> =
        (0..10).map(|index| trial_stats(&[if index < 8 { 1.0 } else { 0.0 }], 1.0)).collect();
    let [low, high] = suite_stats(&ten, 1).wilson.expect("a Wilson interval");
    assert!((low - 0.4902).abs() < 5e-5 && (high - 0.9433).abs() < 5e-5, "[{low}, {high}]");

    let partial = [trial_stats(&[1.0, 0.0, 1.0, 1.0], 1.0), trial_stats(&[], 1.0)];
    assert_eq!(suite_stats(&partial, 5).pass_at_k[4], None);
}

/// The statistics of the trials fixture, recomputed from its trial scores, equal those the
/// reference wrote, bit for bit; and so do its report's scorer summaries.
#[test]
fn the_trials_fixture_statistics_are_recomputed() {
    let report = trials_report();
    let mut per_scorer: std::collections::BTreeMap<String, Vec<TrialStats>> = Default::default();
    for result in &report.results {
        for (name, expected) in result.stats.as_ref().expect("stats") {
            let scores: Vec<f64> = result
                .trials
                .as_ref()
                .expect("trials")
                .iter()
                .filter_map(|trial| {
                    trial.scores.get(name).and_then(super::score::ScoreResult::score)
                })
                .collect();
            let stats = trial_stats(&scores, 1.0);
            assert_eq!(&stats, expected, "{} {name}", result.case_id);
            per_scorer.entry(name.clone()).or_default().push(stats);
        }
    }
    let suite = report.suite.clone().expect("a suite");
    for (name, cases) in &per_scorer {
        assert_eq!(&suite_stats(cases, 3), &suite[name], "{name}");
    }
    let names: Vec<String> = report.scorers.keys().cloned().collect();
    let rebuilt = build_report(&names, report.results.clone());
    assert_eq!((rebuilt.cases, &rebuilt.scorers), (report.cases, &report.scorers));
}

use super::json::{number, to_fixed};

/// Numbers are written as ECMAScript's `Number::toString` writes them, and `toFixed` rounds the
/// exact value of the double with a tie away from zero, where Rust's formatting rounds a tie to
/// even (values worked out from ECMA-262 §21.1.3.3 and §6.1.6.1.20).
#[test]
fn numbers_and_fixed_decimals_are_written_as_ecmascript_writes_them() {
    let written = [1.0, -2.0, 0.5, 1e21, 1.5e-7, 123_456_789_012.0, -0.0];
    assert_eq!(written.map(number), ["1", "-2", "0.5", "1e+21", "1.5e-7", "123456789012", "0"]);
    // 0.0625 and 2.5 are exact ties; 1.005 and 2.675 are a hair below theirs, 0.9995 a hair above.
    let fixed = [(0.0625, 3), (2.5, 0), (1.005, 2), (2.675, 2), (0.9995, 3), (-0.0001, 3)];
    let expected = ["0.063", "3", "1.00", "2.67", "1.000", "-0.000"];
    assert_eq!(fixed.map(|(value, digits)| to_fixed(value, digits)), expected);
    assert_eq!(to_fixed(-2.5 / 9.0, 3), "-0.278");
}
