// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/judges.test.ts
//!
//! Judge scorers and agreement (ADR 0014, sections 5 and 7): FR-EVL7 to FR-EVL10, through the
//! crate's public API. Judges run on scripted models, with a fixed clock and sequential ids.

mod support;

use futures::executor::block_on;
use lugos_core::{Budget, ErrorCode, Message, ModelStreamPart, ResponseFormat, ToolChoice};
use lugos_evals::{
    EvalCase, Expected, GoldenSet, JudgeOptions, JudgeScale, LabelPair, NotScoredCode, Outcome,
    PairwiseInput, PairwiseResult, PairwiseVerdict, ScoreResult, ScorerInput, agreement,
    judge_scorer, pairwise_judge, pairwise_scorer, run_golden_set,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{event, part, replayed};

const RUBRIC: &str =
    "Grade whether the answer gives the refund delay stated in the expected answer.";
const ACTUAL: &str = "Refunds arrive within 14 days.";

fn usage() -> Value {
    json!({ "inputTokens": 50, "outputTokens": 20 })
}

fn reply(text: &str) -> Vec<ModelStreamPart> {
    vec![
        part(json!({ "type": "text-delta", "delta": text })),
        part(json!({ "type": "finish", "finishReason": { "unified": "stop" }, "usage": usage() })),
    ]
}

fn json_reply(value: &Value) -> Vec<ModelStreamPart> {
    reply(&value.to_string())
}

fn test_case() -> EvalCase {
    let mut case = EvalCase::new("refund-delay");
    case.fields.insert("input".to_owned(), json!("When are refunds paid?"));
    let output = Some(json!("Within 14 days of the return."));
    case.expected = Some(Expected { output, ..Expected::default() });
    case
}

fn judged() -> ScorerInput {
    let events = vec![
        event(json!({ "type": "run.started", "runId": "run-1", "agent": "help-desk" })),
        event(json!({ "type": "run.finished", "stopReason": "end", "output": ACTUAL })),
    ];
    ScorerInput::new(test_case(), events)
}

/// The judge options of these tests on `model`: a budget of 2 steps, a fixed clock and ids.
fn fixed(name: &str, model: Arc<FakeModel>) -> JudgeOptions {
    let mut options = JudgeOptions::new(name, model, RUBRIC, Budget::new(2));
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("judge")));
    options
}

fn not_scored_code(result: &ScoreResult) -> Option<NotScoredCode> {
    match &result.outcome {
        Outcome::NotScored { code, .. } => *code,
        Outcome::Scored { .. } => None,
    }
}

/// FR-EVL7: given judgeScorer on a model that replies in the schema, with a score then with a
/// label, when a case is scored, then the score is the reply score or the label mapped score with
/// explanation, label and usage, the rubric is the only system text, the judged material is only
/// in the user message and toolChoice is none
#[test]
fn a_judge_scores_from_its_reply_and_sees_the_material_only_as_data() {
    let scoring = Arc::new(fake_model(vec![json_reply(
        &json!({ "reasoning": "Same delay.", "score": 0.75 }),
    )]));
    let labelling = Arc::new(fake_model(vec![json_reply(
        &json!({ "reasoning": "Same delay.", "label": "correct" }),
    )]));
    let by_score = judge_scorer(fixed("judge", Arc::clone(&scoring)), JudgeScale::Score, false)
        .expect("a judge");
    let labels =
        vec![("correct".to_owned(), 1.0), ("partial".to_owned(), 0.5), ("wrong".to_owned(), 0.0)];
    let by_label =
        judge_scorer(fixed("judge", Arc::clone(&labelling)), JudgeScale::Labels(labels), false)
            .expect("a judge");

    let usage: lugos_core::Usage = serde_json::from_value(usage()).expect("a usage");
    let mut expected = ScoreResult::scored(0.75);
    expected.explanation = Some("Same delay.".to_owned());
    expected.usage = Some(usage);
    assert_eq!(block_on(by_score.score(&judged())).expect("scored"), expected);
    let mut expected = ScoreResult::scored(1.0);
    expected.explanation = Some("Same delay.".to_owned());
    expected.label = Some("correct".to_owned());
    expected.usage = Some(usage);
    assert_eq!(block_on(by_label.score(&judged())).expect("scored"), expected);
    for model in [scoring, labelling] {
        let request = model.requests().into_iter().next().expect("the judge sent a request");
        assert_eq!(request.tool_choice, ToolChoice::None);
        assert!(request.tools.is_empty());
        let system: Vec<&Message> =
            request.messages.iter().filter(|m| matches!(m, Message::System { .. })).collect();
        assert_eq!(system, [&Message::System { content: RUBRIC.to_owned() }]);
        let (users, others): (Vec<&Message>, Vec<&Message>) =
            request.messages.iter().partition(|m| matches!(m, Message::User { .. }));
        for material in ["When are refunds paid?", ACTUAL, "Within 14 days of the return."] {
            assert!(!json!(others).to_string().contains(material));
            let quoted = json!(material).to_string();
            assert!(json!(users).to_string().contains(&quoted[1..quoted.len() - 1]));
        }
    }
}

/// FR-EVL8: given a judge reply that is not JSON, one outside the schema, a judge run ending on
/// its budget, a model error and a reply with a tool call, when a case is scored, then it is not
/// scored with output_invalid for the first two and judge_failed for the others, never 0, and the
/// report does not reject
#[test]
fn a_failed_judge_is_not_scored_never_0() {
    let tool_call = || {
        vec![
            part(json!({ "type": "tool-call", "callId": "c1", "name": "search", "input": "{}" })),
            part(
                json!({ "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": usage() }),
            ),
        ]
    };
    let scripts = vec![
        vec![reply("It looks right.")],
        vec![json_reply(&json!({ "reasoning": "Fine.", "score": 2 }))],
        vec![json_reply(&json!({ "reasoning": "Fine.", "score": 0.5 }))],
        vec![vec![part(json!({ "type": "error",
            "error": { "name": "Error", "message": "upstream down" }, "requestSent": true }))]],
        vec![tool_call(), tool_call()],
    ];
    let mut results = Vec::new();
    for (index, script) in scripts.into_iter().enumerate() {
        let mut options = fixed("judge", Arc::new(fake_model(script)));
        // The third judge has a budget too small for its single model call.
        if index == 2 {
            options.budget.max_input_tokens = Some(1);
        }
        let scorer = judge_scorer(options, JudgeScale::Score, false).expect("a judge");
        let run = |_: &EvalCase, _: u64| replayed(judged().events);
        let report =
            block_on(run_golden_set(&GoldenSet::new(vec![test_case()], run, vec![scorer])))
                .expect("the report does not reject");
        results.push(report.results[0].scores["judge"].clone());
    }

    let codes: Vec<Option<NotScoredCode>> = results.iter().map(not_scored_code).collect();
    use NotScoredCode::{JudgeFailed, OutputInvalid};
    assert_eq!(
        codes,
        [
            Some(OutputInvalid),
            Some(OutputInvalid),
            Some(JudgeFailed),
            Some(JudgeFailed),
            Some(JudgeFailed)
        ]
    );
    assert!(results.iter().all(|result| result.score().is_none()));
}

/// FR-EVL9: given pairwise replies that agree across both orders, that disagree, and where one
/// order is invalid, when compare runs, then agreement gives the verdict, disagreement a tie and
/// an invalid order not scored, raw holds both verdicts mapped back, and pairwiseScorer scores
/// candidate 1, tie 0.5 and baseline 0
#[test]
fn a_pairwise_judge_counts_a_verdict_only_when_both_orders_agree() {
    let verdict = |value: &str| json_reply(&json!({ "reasoning": "Compared.", "verdict": value }));
    let judge = |script: Vec<Vec<ModelStreamPart>>| {
        let model = Arc::new(fake_model(script));
        let compare = pairwise_judge(fixed("pairwise", Arc::clone(&model))).expect("a judge");
        (model, compare)
    };
    let pair = || PairwiseInput {
        input: "When are refunds paid?".to_owned(),
        baseline: json!("In two weeks."),
        candidate: Some(json!(ACTUAL)),
    };

    // The second run shows the candidate first, so its "first" means the candidate.
    let (agreeing_model, agreeing) = judge(vec![verdict("second"), verdict("first")]);
    let (_, disagreeing) = judge(vec![verdict("first"), verdict("first")]);
    let (_, invalid) = judge(vec![verdict("second"), reply("not json")]);

    use PairwiseVerdict::{Baseline, Candidate, Tie};
    let compared =
        |compare: &lugos_evals::PairwiseCompare| block_on(compare(pair())).expect("compared");
    assert_eq!(
        compared(&agreeing),
        PairwiseResult::Verdict { verdict: Candidate, raw: [Candidate, Candidate] }
    );
    assert_eq!(
        compared(&disagreeing),
        PairwiseResult::Verdict { verdict: Tie, raw: [Baseline, Candidate] }
    );
    assert!(matches!(
        compared(&invalid),
        PairwiseResult::NotScored { code: NotScoredCode::OutputInvalid, .. }
    ));
    let users: Vec<String> = agreeing_model
        .requests()
        .iter()
        .map(|request| {
            let users: Vec<&Message> =
                request.messages.iter().filter(|m| matches!(m, Message::User { .. })).collect();
            json!(users).to_string()
        })
        .collect();
    let at = |text: &str, part: &str| text.find(part).expect("in the user message");
    assert!(at(&users[0], "In two weeks.") < at(&users[0], "14 days"));
    assert!(at(&users[1], "14 days") < at(&users[1], "In two weeks."));

    let score_of = |script: Vec<Vec<ModelStreamPart>>| {
        let scorer = pairwise_scorer(judge(script).1, |_: &EvalCase| Some(json!("In two weeks.")));
        block_on(scorer.score(&judged())).expect("scored")
    };
    assert_eq!(score_of(vec![verdict("second"), verdict("first")]).score(), Some(1.0));
    assert_eq!(score_of(vec![verdict("tie"), verdict("tie")]).score(), Some(0.5));
    assert_eq!(score_of(vec![verdict("first"), verdict("second")]).score(), Some(0.0));
    let without = pairwise_scorer(judge(vec![]).1, |_: &EvalCase| None);
    let result = block_on(without.score(&judged())).expect("scored");
    assert_eq!(not_scored_code(&result), Some(NotScoredCode::NotApplicable));
}

/// FR-EVL10: given label pairs forming the 2x2 table of ADR 0014, then pairs with p_e = 1, then a
/// duplicate id, when agreement runs, then percent agreement and kappa equal 0.7 and 0.4, kappa is
/// null when p_e = 1, and a duplicate id throws
#[test]
fn agreement_gives_kappa_and_a_label_out_of_range_is_refused() {
    let cells = [("yes", "yes", 20), ("yes", "no", 5), ("no", "yes", 10), ("no", "no", 15)];
    let pair = |id: String, judge: &str, human: &str| LabelPair {
        id,
        judge: judge.to_owned(),
        human: human.to_owned(),
    };
    let pairs: Vec<LabelPair> = cells
        .iter()
        .flat_map(|(judge, human, count)| {
            (0..*count).map(move |index| pair(format!("{judge}-{human}-{index}"), judge, human))
        })
        .collect();

    let result = agreement(&pairs).expect("distinct ids");

    assert!((result.agreement - 0.7).abs() < 5e-13);
    assert!((result.kappa.expect("a kappa") - 0.4).abs() < 5e-13);
    let same = [pair("a".to_owned(), "yes", "yes"), pair("b".to_owned(), "yes", "yes")];
    let all_yes = agreement(&same).expect("distinct ids");
    assert_eq!((all_yes.agreement, all_yes.kappa), (1.0, None));
    let twice = [pair("a".to_owned(), "yes", "yes"), pair("a".to_owned(), "no", "yes")];
    assert_eq!(agreement(&twice).expect_err("a duplicate id").code, ErrorCode::ConfigInvalid);
    // A label scored outside [0, 1] is refused before any model call (judge finding 4).
    let model = Arc::new(fake_model(vec![]));
    let options = JudgeOptions::new("judge", model, RUBRIC, Budget::new(1));
    let labels = vec![("good".to_owned(), 2.0), ("bad".to_owned(), 0.0)];
    let error = judge_scorer(options, JudgeScale::Labels(labels), false).expect_err("out of range");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
}

/// The subset of JSON Schema the judge sends: enough to read which fixtures it accepts.
fn schema_accepts(schema: &Value, value: &Value) -> bool {
    let Some(schema) = schema.as_object() else { return false };
    if let Some(Value::Array(allowed)) = schema.get("enum") {
        if !allowed.contains(value) {
            return false;
        }
    }
    match schema.get("type").and_then(Value::as_str) {
        Some("string") => value.is_string(),
        Some("number") => value.as_f64().is_some_and(|number| {
            schema.get("minimum").and_then(Value::as_f64).is_none_or(|min| number >= min)
                && schema.get("maximum").and_then(Value::as_f64).is_none_or(|max| number <= max)
        }),
        Some("object") => {
            let (Some(value), Some(properties), Some(Value::Array(required))) =
                (value.as_object(), schema.get("properties"), schema.get("required"))
            else {
                return false;
            };
            required.iter().all(|key| key.as_str().is_some_and(|key| value.contains_key(key)))
                && value.iter().all(|(key, field)| match properties.get(key) {
                    Some(property) => schema_accepts(property, field),
                    None => schema.get("additionalProperties") != Some(&Value::Bool(false)),
                })
        }
        _ => false,
    }
}

/// given fixture replies, when the JSON Schema sent to the model and the judge validator read
/// them, then both accept exactly the same ones
#[test]
fn the_schema_and_the_validator_accept_the_same_replies() {
    let fixtures = [
        json!({ "reasoning": "Fine.", "score": 0.5 }),
        json!({ "reasoning": "Fine.", "score": 0 }),
        json!({ "reasoning": "Fine.", "score": 1 }),
        json!({ "reasoning": "Fine.", "score": 1.5 }),
        json!({ "reasoning": "Fine.", "score": -0.1 }),
        json!({ "reasoning": "Fine.", "score": "0.5" }),
        json!({ "reasoning": 3, "score": 0.5 }),
        json!({ "score": 0.5 }),
        json!({ "reasoning": "Fine." }),
        json!({ "reasoning": "Fine.", "score": 0.5, "extra": true }),
        json!({ "reasoning": "Fine.", "label": "correct" }),
        json!([]),
        json!("Fine."),
        json!(null),
    ];
    for fixture in fixtures {
        let model = Arc::new(fake_model(vec![json_reply(&fixture)]));
        let scorer = judge_scorer(fixed("judge", Arc::clone(&model)), JudgeScale::Score, false)
            .expect("a judge");
        let result = block_on(scorer.score(&judged())).expect("scored");
        let format = model.requests().into_iter().next().map(|request| request.response_format);
        let Some(ResponseFormat::Json { schema }) = format else {
            panic!("the judge asked for no JSON answer")
        };

        assert_eq!(
            result.score().is_some(),
            schema_accepts(&Value::Object(schema), &fixture),
            "{fixture}"
        );
    }
}
