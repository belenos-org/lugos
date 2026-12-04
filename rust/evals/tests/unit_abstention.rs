// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The score function of `abstained_correctly` on recorded runs, before `run_golden_set` (M15
//! T21c2) lets the reference's tests of `score-abstention.test.ts` run.

mod support;

use futures::executor::block_on;
use lugos_evals::{EvalCase, ScoreResult, ScoredRun, ScorerInput, abstained_correctly};
use serde_json::Value;
use std::sync::Arc;
use support::recorded_run;

/// Given cases labelled to abstain or answer and an unlabelled one, when abstained_correctly
/// scores runs whose answer is or is not the refusal text, then a match scores 1, a mismatch 0 and
/// the unlabelled case is not scored
#[test]
fn abstention_scores_the_match_with_the_label() {
    let refusal = "I do not know.";
    let scorer = abstained_correctly(Arc::new(move |run: ScoredRun<'_>| {
        run.result.output == Some(Value::String(refusal.to_owned()))
    }));
    let input = |id: &str, label: Option<bool>, answer: &str| {
        let run = recorded_run(vec![], answer);
        let mut case = EvalCase::new(id);
        case.should_abstain = label;
        ScorerInput::new(case, run.events)
    };
    let cases = [
        (input("abstains-rightly", Some(true), refusal), ScoreResult::scored(1.0)),
        (input("answers-rightly", Some(false), "Within 14 days."), ScoreResult::scored(1.0)),
        (input("answers-wrongly", Some(true), "The cat is grey."), ScoreResult::scored(0.0)),
        (input("abstains-wrongly", Some(false), refusal), ScoreResult::scored(0.0)),
        (
            input("unlabelled", None, "Within 14 days."),
            ScoreResult::not_scored("case unlabelled has no shouldAbstain label"),
        ),
    ];

    assert_eq!(scorer.name, "abstainedCorrectly");
    for (input, expected) in cases {
        assert_eq!(
            block_on(scorer.score(&input)).expect("a result"),
            expected,
            "{}",
            input.case.id
        );
    }
}
