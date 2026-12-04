// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/gate-ci-on-thresholds.test.ts
//!
//! Task: fail a CI job when a scorer's mean falls below the minimum the team agreed on: every field
//! of a check and the threshold mistakes. The report is the one the reference's golden set gives
//! (three cases; `relevance` scores 1 and 0.5, `faithfulness` 0.5 and 0.5, `Judged` nothing, the
//! third case not scored by any), written as data until `run_golden_set` comes (M15 T21c2).

use lugos_core::ErrorCode;
use lugos_evals::{GoldenSetReport, ThresholdCheck, check_thresholds};
use serde_json::json;
use std::collections::BTreeMap;

fn report() -> GoldenSetReport {
    let not_scored = json!({ "notScored": "no label" });
    let no_judge = json!({ "notScored": "no judge" });
    serde_json::from_value(json!({
        "cases": 3,
        "scorers": {
            "relevance": { "mean": 0.75, "scored": 2, "notScored": 1 },
            "faithfulness": { "mean": 0.5, "scored": 2, "notScored": 1 },
            "Judged": { "mean": null, "scored": 0, "notScored": 3 },
        },
        "results": [
            { "caseId": "q1", "scores": { "relevance": { "score": 1 },
                "faithfulness": { "score": 0.5 }, "Judged": no_judge } },
            { "caseId": "q2", "scores": { "relevance": { "score": 0.5 },
                "faithfulness": { "score": 0.5 }, "Judged": no_judge } },
            { "caseId": "q3", "scores": { "relevance": not_scored,
                "faithfulness": not_scored, "Judged": no_judge } },
        ],
    }))
    .expect("a report")
}

fn thresholds(entries: &[(&str, f64)]) -> BTreeMap<String, f64> {
    entries.iter().map(|(name, minimum)| ((*name).to_owned(), *minimum)).collect()
}

fn check(scorer: &str, mean: Option<f64>, minimum: f64, passed: bool) -> ThresholdCheck {
    let reason = mean.is_none().then(|| "no scored case".to_owned());
    ThresholdCheck { scorer: scorer.to_owned(), minimum, mean, passed, reason }
}

/// FR-EV3: given a report and thresholds: one met, one missed, one for a scorer whose cases are
/// all not scored; a threshold naming an unknown scorer, when checkThresholds checks them, then the
/// first passes; the second fails with its mean and minimum; the third fails with "no scored case";
/// not-scored cases never count as 0; the unknown scorer throws LugosConfigError
#[test]
fn thresholds_pass_fail_or_have_no_scored_case() {
    let wanted = thresholds(&[("relevance", 0.75), ("faithfulness", 0.7), ("Judged", 0.5)]);

    let checks = check_thresholds(&report(), &wanted).expect("known scorers");

    // Sorted by scorer name in code-unit order, not by locale: capitals first, so Judged comes
    // before faithfulness. relevance's mean is 0.75 over its two scored cases (q3 is not counted
    // as 0, which would give 0.5), and a mean equal to the minimum passes.
    assert_eq!(
        checks,
        vec![
            check("Judged", None, 0.5, false),
            check("faithfulness", Some(0.5), 0.7, false),
            check("relevance", Some(0.75), 0.75, true),
        ]
    );

    // A CI script fails the job itself: check_thresholds returns values and never fails on a low
    // score.
    let message = checks
        .iter()
        .filter(|check| !check.passed)
        .map(|check| match (check.mean, &check.reason) {
            (Some(mean), _) => format!("{}: {mean} < {}", check.scorer, check.minimum),
            (None, reason) => format!("{}: {}", check.scorer, reason.as_deref().unwrap_or("")),
        })
        .collect::<Vec<_>>()
        .join("; ");
    assert_eq!(message, "Judged: no scored case; faithfulness: 0.5 < 0.7");

    let typo = thresholds(&[("relevance", 0.5), ("relevence", 0.5)]);
    let error = check_thresholds(&report(), &typo).expect_err("an unknown scorer");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert_eq!(error.message, "threshold for unknown scorer relevence");
}

/// given a threshold named like an inherited object property, or no threshold at all, when
/// checkThresholds checks them, then the property name is an unknown scorer and no threshold gives
/// no check
#[test]
fn a_property_name_is_an_unknown_scorer_and_no_threshold_no_check() {
    let error =
        check_thresholds(&report(), &thresholds(&[("toString", 0.5)])).expect_err("unknown");
    assert_eq!(error.message, "threshold for unknown scorer toString");
    assert_eq!(check_thresholds(&report(), &BTreeMap::new()).expect("no threshold"), Vec::new());
}
