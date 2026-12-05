// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/grade-answers-with-a-judge-model.test.ts
//!
//! Task: grade free-text answers with a judge model of your choice, check the judge against human
//! labels before trusting it, and see what happens when the judge answers badly.

mod support;

use futures::executor::block_on;
use lugos_core::{Budget, Message, ModelStreamPart};
use lugos_evals::{
    Agreement, EvalCase, Expected, GoldenSet, JudgeOptions, JudgeScale, LabelPair, NotScoredCode,
    Outcome, RunEvents, ScoreResult, ScorerSummary, agreement, judge_scorer, run_golden_set,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use serde_json::json;
use std::sync::Arc;
use support::{event, part, replayed};

fn cases() -> Vec<EvalCase> {
    let question = |id: &str, input: &str, expected: &str| {
        let mut case = EvalCase::new(id);
        case.fields.insert("input".to_owned(), json!(input));
        case.expected = Some(Expected { output: Some(json!(expected)), ..Expected::default() });
        case
    };
    vec![
        question("refund-delay", "When are refunds paid?", "Within 14 days."),
        question("opening-hours", "When do you open?", "At 9."),
    ]
}

// The answers of the agent under test, as recorded events.
fn recorded(case: &EvalCase, _trial: u64) -> Result<RunEvents, lugos_core::LugosError> {
    let answer = match case.id.as_str() {
        "refund-delay" => "You get your money back within two weeks.",
        _ => "We open at 10.",
    };
    replayed(vec![
        event(
            json!({ "type": "run.started", "runId": format!("run-{}", case.id), "agent": "help-desk" }),
        ),
        event(json!({ "type": "run.finished", "stopReason": "end", "output": answer })),
    ])
}

fn verdict(text: &str, usage: Option<(u64, u64)>) -> Vec<ModelStreamPart> {
    let mut finish = json!({ "type": "finish", "finishReason": { "unified": "stop" } });
    if let Some((input, output)) = usage {
        finish["usage"] = json!({ "inputTokens": input, "outputTokens": output });
    }
    vec![part(json!({ "type": "text-delta", "delta": text })), part(finish)]
}

// Rubric, model, budget and scale are the application's choices: lugos has no default judge.
// The judge answers JSON in a schema lugos fixes: its reasoning first, then its verdict.
fn judge(model: Arc<FakeModel>) -> JudgeOptions {
    let rubric = "Say whether the answer states the same fact as the expected answer.";
    let mut budget = Budget::new(1);
    budget.max_output_tokens = Some(200);
    let mut options = JudgeOptions::new("correctness", model, rubric, budget);
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("judge")));
    options
}

fn scale() -> JudgeScale {
    JudgeScale::Labels(vec![("correct".to_owned(), 1.0), ("wrong".to_owned(), 0.0)])
}

/// given a judge scorer with a rubric and labels, when the golden set runs, then each case gets
/// the label score, the judge reasoning as explanation and the judge usage
#[test]
fn each_case_gets_the_label_score_reasoning_and_usage() {
    // The judge's model is the application's own adapter; here a scripted one, offline.
    let judge_model = Arc::new(fake_model(vec![
        verdict(r#"{"reasoning":"Two weeks is 14 days.","label":"correct"}"#, Some((80, 12))),
        verdict(r#"{"reasoning":"10 is not 9.","label":"wrong"}"#, Some((78, 10))),
    ]));
    let scorer = judge_scorer(judge(Arc::clone(&judge_model)), scale(), false).expect("a judge");

    let report = block_on(run_golden_set(&GoldenSet::new(cases(), recorded, vec![scorer])))
        .expect("the set runs");

    let graded = |score: f64, label: &str, explanation: &str, usage: (u64, u64)| {
        let mut result = ScoreResult::scored(score);
        result.label = Some(label.to_owned());
        result.explanation = Some(explanation.to_owned());
        result.usage = Some(
            serde_json::from_value(json!({ "inputTokens": usage.0, "outputTokens": usage.1 }))
                .expect("a usage"),
        );
        result
    };
    let scores: Vec<&ScoreResult> =
        report.results.iter().map(|row| &row.scores["correctness"]).collect();
    assert_eq!(
        scores,
        [
            &graded(1.0, "correct", "Two weeks is 14 days.", (80, 12)),
            &graded(0.0, "wrong", "10 is not 9.", (78, 10)),
        ]
    );
    // The judged material reaches the judge only as data in its user message.
    let request = judge_model.requests().into_iter().next().expect("a request");
    let rubric = "Say whether the answer states the same fact as the expected answer.";
    assert_eq!(request.messages[0], Message::System { content: rubric.to_owned() });
    assert!(json!(request.messages[1]).to_string().contains("two weeks"));
}

/// given a judge whose reply is not in the schema, when a case is scored, then the case is not
/// scored with code output_invalid, never 0
#[test]
fn a_reply_outside_the_schema_is_not_scored() {
    let model = Arc::new(fake_model(vec![verdict("Looks correct to me.", None)]));
    let scorer = judge_scorer(judge(model), scale(), false).expect("a judge");

    let report =
        block_on(run_golden_set(&GoldenSet::new(cases()[..1].to_vec(), recorded, vec![scorer])))
            .expect("the set runs");

    assert!(matches!(
        report.results[0].scores["correctness"].outcome,
        Outcome::NotScored { code: Some(NotScoredCode::OutputInvalid), .. }
    ));
    assert_eq!(
        report.scorers["correctness"],
        ScorerSummary { mean: None, scored: 0, not_scored: 1 }
    );
}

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
