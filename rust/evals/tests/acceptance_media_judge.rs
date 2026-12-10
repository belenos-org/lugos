// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Judges and passages with media (ADR 0025 §5 and §7): a judge sees a text rendering of a case
//! input with media parts, never bytes or a URL; tool content yields no passages, which are read
//! from `value` results only. Ports `packages/evals/test/acceptance/media-judge.test.ts` (M20),
//! under `Ports: none` until the pin moves (ADR 0026 §7).

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, Budget, ModelRequest, ModelStreamPart};
use lugos_evals::{
    CitationsOptions, EvalCase, Forbidden, ForbiddenSourceOptions, JudgeOptions, JudgeScale,
    RunCase, ScorerInput, citations_in_context, judge_scorer, no_forbidden_source, pairwise_judge,
    pairwise_scorer,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{event, part};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PDF_DATA: &str = "JVBERi0xLjQK";
const URL_PART: &str = "https://files.example.test/scan.png?sig=SIGNED";

fn test_case() -> EvalCase {
    let case = json!({
        "id": "invoice",
        "input": [
            { "type": "text", "text": "Is this invoice paid?" },
            { "type": "image", "mediaType": "image/png", "data": PNG_DATA },
            {
                "type": "file", "mediaType": "application/pdf", "filename": "report.pdf",
                "data": PDF_DATA,
            },
            { "type": "image", "mediaType": "image/jpeg", "url": URL_PART },
        ],
        "expected": { "output": "Paid on 3 May." },
    });
    EvalCase::from(serde_json::from_value::<RunCase>(case).expect("a run case"))
}

fn reply(value: &Value) -> Vec<ModelStreamPart> {
    vec![
        part(json!({ "type": "text-delta", "delta": value.to_string() })),
        part(json!({ "type": "finish", "finishReason": { "unified": "stop" } })),
    ]
}

fn run(output: &str, more: Vec<AgentEvent>) -> ScorerInput {
    let mut events =
        vec![event(json!({ "type": "run.started", "runId": "run-1", "agent": "billing" }))];
    events.extend(more);
    events.push(event(json!({ "type": "run.finished", "stopReason": "end", "output": output })));
    ScorerInput::new(test_case(), events)
}

fn fixed(name: &str, model: Arc<lugos_testing::FakeModel>, rubric: &str) -> JudgeOptions {
    let mut options = JudgeOptions::new(name, model, rubric, Budget::new(2));
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("judge")));
    options
}

/// The text of every user message a judge's model received.
fn user_text(requests: &[ModelRequest]) -> String {
    let messages: Vec<Value> = requests
        .iter()
        .map(|request| serde_json::to_value(&request.messages[1..]).expect("JSON"))
        .collect();
    Value::Array(messages).to_string()
}

/// FR-MED13: given a case whose input holds an image, a PDF and an image URL, judged by
/// judgeScorer and pairwiseJudge, and a run whose retrieval tool returns citations as tool
/// content, when they are scored, then each judge model sees [image image/png] and [file
/// application/pdf report.pdf] and no base64 or URL, and the content result yields no passages
#[test]
fn judges_see_a_text_rendering_and_tool_content_yields_no_passages() {
    let model =
        Arc::new(fake_model(vec![reply(&json!({ "reasoning": "Same date.", "score": 1 }))]));
    let judge = judge_scorer(
        fixed("judge", model.clone(), "Grade the payment date."),
        JudgeScale::Score,
        false,
    )
    .expect("a judge");
    let scored = block_on(judge.score(&run("Paid on 3 May.", vec![]))).expect("a score");
    assert_eq!(scored.score(), Some(1.0));
    let pair_model = Arc::new(fake_model(vec![
        reply(&json!({ "reasoning": "A.", "verdict": "tie" })),
        reply(&json!({ "reasoning": "B.", "verdict": "tie" })),
    ]));
    let compare = pairwise_judge(fixed("pair", pair_model.clone(), "Prefer the exact date."))
        .expect("a judge");
    let pairwise = pairwise_scorer(compare, |_| Some(json!("Paid.")));
    let scored = block_on(pairwise.score(&run("Paid on 3 May.", vec![]))).expect("a score");
    assert_eq!(scored.label.as_deref(), Some("tie"));

    for seen in [user_text(&model.requests()), user_text(&pair_model.requests())] {
        assert!(seen.contains("Is this invoice paid?"), "{seen}");
        assert!(seen.contains("[image image/png]"), "{seen}");
        assert!(seen.contains("[file application/pdf report.pdf]"), "{seen}");
        assert!(seen.contains("[image image/jpeg]"), "{seen}");
        for forbidden in [PNG_DATA, PDF_DATA, URL_PART, "files.example.test"] {
            assert!(!seen.contains(forbidden), "{forbidden}");
        }
    }

    let passage = json!({
        "id": "inv#0", "documentId": "inv", "content": "Paid on 3 May.", "similarity": 0.9,
        "source": {},
    });
    let retrieved = event(json!({
        "type": "tool.result",
        "result": {
            "callId": "c1", "name": "search", "kind": "content",
            "output": { "abstain": false, "passages": [passage] },
            "content": [{ "type": "image", "mediaType": "image/png", "data": PNG_DATA }],
        },
    }));
    let scored_run = run("Paid on 3 May. [inv#0]", vec![retrieved]);
    let cited = citations_in_context(CitationsOptions::new(Arc::new(|_| vec!["inv#0".to_owned()])));
    assert_eq!(block_on(cited.score(&scored_run)).expect("a score").score(), Some(0.0));
    let options = ForbiddenSourceOptions::new(Forbidden::Ids(vec!["inv#0".to_owned()]));
    let forbidding = no_forbidden_source(options).expect("a scorer");
    assert_eq!(block_on(forbidding.score(&scored_run)).expect("a score").score(), Some(1.0));
}
