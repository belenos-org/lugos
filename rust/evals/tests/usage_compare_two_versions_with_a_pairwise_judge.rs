// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/compare-two-versions-with-a-pairwise-judge.test.ts
//!
//! Task: decide whether a new version of an agent answers better than the current one, with a
//! judge that sees both answers in both orders, so that it cannot favour a position.

mod support;

use futures::executor::block_on;
use lugos_core::{Budget, ModelStreamPart};
use lugos_evals::{
    EvalCase, GoldenSet, JudgeOptions, NotScoredCode, PairwiseCompare, PairwiseInput,
    PairwiseResult, PairwiseVerdict, RunEvents, ScoreResult, pairwise_judge, pairwise_scorer,
    run_golden_set,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::json;
use std::sync::Arc;
use support::{event, part, replayed};

fn verdict(value: &str) -> Vec<ModelStreamPart> {
    let text = json!({ "reasoning": "Compared.", "verdict": value }).to_string();
    vec![
        part(json!({ "type": "text-delta", "delta": text })),
        part(json!({ "type": "finish", "finishReason": { "unified": "stop" } })),
    ]
}

fn judge_with(script: Vec<Vec<ModelStreamPart>>) -> PairwiseCompare {
    let rubric = "Prefer the answer that is correct and shorter.";
    let model = Arc::new(fake_model(script));
    let mut options = JudgeOptions::new("preference", model, rubric, Budget::new(1));
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("judge")));
    pairwise_judge(options).expect("a judge")
}

/// given a judge that prefers the candidate in both orders, when compare runs, then the verdict
/// is candidate; when the orders disagree, it is a tie
#[test]
fn a_verdict_counts_only_when_both_orders_agree() {
    let pair = || PairwiseInput {
        input: "When are refunds paid?".to_owned(),
        baseline: json!("Soon."),
        candidate: Some(json!("Within 14 days.")),
    };

    // The first run shows the baseline first, the second shows the candidate first.
    let agreeing: PairwiseResult =
        block_on(judge_with(vec![verdict("second"), verdict("first")])(pair())).expect("compared");
    let positional =
        block_on(judge_with(vec![verdict("first"), verdict("first")])(pair())).expect("compared");

    let candidate = PairwiseVerdict::Candidate;
    assert_eq!(
        agreeing,
        PairwiseResult::Verdict { verdict: candidate, raw: [candidate, candidate] }
    );
    // A judge that always picks whatever comes first prefers neither answer.
    assert_eq!(
        positional,
        PairwiseResult::Verdict {
            verdict: PairwiseVerdict::Tie,
            raw: [PairwiseVerdict::Baseline, PairwiseVerdict::Candidate]
        }
    );
}

/// given a golden set whose cases hold the current answer, when pairwiseScorer scores the new
/// version, then a win scores 1, a tie 0.5, a loss 0, and a case without a baseline is not scored
#[test]
fn the_new_version_scores_against_the_current_answer() {
    // Each case keeps the current version's answer as its baseline.
    let question = |id: &str, input: &str, baseline: Option<&str>| {
        let mut case = EvalCase::new(id);
        case.fields.insert("input".to_owned(), json!(input));
        if let Some(baseline) = baseline {
            case.fields.insert("baseline".to_owned(), json!(baseline));
        }
        case
    };
    let cases = vec![
        question("refunds", "When are refunds paid?", Some("Soon.")),
        question("hours", "When do you open?", Some("At 9.")),
        question("new-question", "Do you ship abroad?", None),
    ];
    let recorded = |case: &EvalCase, _trial: u64| -> Result<RunEvents, lugos_core::LugosError> {
        let output = match case.id.as_str() {
            "refunds" => "Within 14 days.",
            "hours" => "At 9.",
            _ => "Yes, within the EU.",
        };
        replayed(vec![
            event(
                json!({ "type": "run.started", "runId": format!("run-{}", case.id), "agent": "help-desk" }),
            ),
            event(json!({ "type": "run.finished", "stopReason": "end", "output": output })),
        ])
    };
    let compare =
        judge_with(vec![verdict("second"), verdict("first"), verdict("tie"), verdict("tie")]);
    let baseline_of = |case: &EvalCase| case.fields.get("baseline").cloned();

    let set = GoldenSet::new(cases, recorded, vec![pairwise_scorer(compare, baseline_of)]);
    let report = block_on(run_golden_set(&set)).expect("the set runs");

    let labelled = |score: f64, label: &str| {
        let mut result = ScoreResult::scored(score);
        result.label = Some(label.to_owned());
        result
    };
    let scores: Vec<ScoreResult> =
        report.results.iter().map(|row| row.scores["pairwise"].clone()).collect();
    assert_eq!(
        scores,
        [
            labelled(1.0, "candidate"),
            labelled(0.5, "tie"),
            ScoreResult::not_scored("case new-question has no baseline")
                .with_code(NotScoredCode::NotApplicable),
        ]
    );
}
