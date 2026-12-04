// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/grade-answers-with-a-judge-model.test.ts
//!
//! Task: grade answers with a judge model, and measure how far the judge agrees with a human
//! reviewer. The judge scorer comes with `judge_scorer` (M15 T21c2); this file holds the agreement.

use lugos_evals::{Agreement, LabelPair, agreement};

/// given labels from the judge and from a human reviewer on the same items, when agreement runs,
/// then it gives the observed agreement and Cohen kappa
#[test]
fn agreement_gives_the_observed_agreement_and_kappa() {
    let pair = |id: &str, judge: &str, human: &str| LabelPair {
        id: id.to_owned(),
        judge: judge.to_owned(),
        human: human.to_owned(),
    };
    let pairs = [
        pair("q1", "correct", "correct"),
        pair("q2", "correct", "wrong"),
        pair("q3", "wrong", "wrong"),
        pair("q4", "wrong", "wrong"),
    ];

    let result: Agreement = agreement(&pairs).expect("distinct ids");

    // 3 of 4 agree; chance agreement is 0.5 × 0.25 + 0.5 × 0.75 = 0.5, so kappa = 0.5.
    assert_eq!(result, Agreement { agreement: 0.75, kappa: Some(0.5) });
}
