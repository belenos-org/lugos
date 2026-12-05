// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/score-abstention.test.ts
//!
//! Task: check that the agent says "I do not know" exactly when it should: every outcome of
//! `abstained_correctly`, the unlabelled case included, and an abstention read from the run's
//! events rather than from a fixed refusal text.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, LugosError, RunOptions};
use lugos_evals::{
    CaseScores, EvalCase, GoldenSet, RunEvents, ScoreResult, ScoredRun, ScorerSummary,
    abstained_correctly, run_golden_set,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use support::{event, replayed, replying};

const ABSTENTION: &str = "I do not know.";

// What abstaining means is the application's decision: here, the agent's exact refusal text.
fn abstained(run: ScoredRun<'_>) -> bool {
    run.result.output == Some(Value::String(ABSTENTION.to_owned()))
}

fn answer_with(case: &EvalCase, _trial: u64) -> Result<RunEvents, LugosError> {
    let reply = case.fields["reply"].as_str().unwrap_or_default();
    Ok(replying(reply, Some((20, 4)), &case.id, 2)
        .run(case.id.clone(), RunOptions::default())?
        .boxed())
}

fn question(id: &str, label: Option<bool>, reply: &str) -> EvalCase {
    let mut case = EvalCase::new(id);
    case.should_abstain = label;
    case.fields.insert("reply".to_owned(), json!(reply));
    case
}

/// FR-SC1: given cases labelled to abstain or answer, observed runs and a caller abstained
/// accessor, when abstainedCorrectly scores them, then matching cases score 1, others 0 and an
/// unlabelled case is not scored
#[test]
fn matching_cases_score_1_and_an_unlabelled_case_is_not_scored() {
    let cases = vec![
        question("abstains-rightly", Some(true), ABSTENTION),
        question("answers-rightly", Some(false), "Within 14 days."),
        question("answers-wrongly", Some(true), "The cat is grey."),
        question("abstains-wrongly", Some(false), ABSTENTION),
        question("unlabelled", None, "Within 14 days."),
    ];
    let scorers = vec![abstained_correctly(Arc::new(abstained))];

    let report = block_on(run_golden_set(&GoldenSet::new(cases, answer_with, scorers)))
        .expect("the set runs");

    let rows: Vec<(&str, &ScoreResult)> = report
        .results
        .iter()
        .map(|row| (row.case_id.as_str(), &row.scores["abstainedCorrectly"]))
        .collect();
    let unlabelled = ScoreResult::not_scored("case unlabelled has no shouldAbstain label");
    assert_eq!(
        rows,
        [
            ("abstains-rightly", &ScoreResult::scored(1.0)),
            ("answers-rightly", &ScoreResult::scored(1.0)),
            ("answers-wrongly", &ScoreResult::scored(0.0)),
            ("abstains-wrongly", &ScoreResult::scored(0.0)),
            ("unlabelled", &unlabelled),
        ]
    );
    assert_eq!(
        report.scorers["abstainedCorrectly"],
        ScorerSummary { mean: Some(0.5), scored: 4, not_scored: 1 }
    );
}

/// given a retrieval agent whose search tool reports abstain: true when it finds nothing, when
/// abstained reads the run events, then the score follows what the tool found, whatever the
/// wording of the answer
#[test]
fn the_score_follows_what_the_search_tool_found() {
    // More robust than matching a refusal text: the citation shape `{ abstain, passages }` says
    // whether retrieval found anything, and the scorer receives every event of the run.
    let search_found_nothing = |run: ScoredRun<'_>| {
        run.events.iter().any(|event| match event {
            AgentEvent::ToolResult { result } => {
                result.name == "search" && result.output.get("abstain") == Some(&Value::Bool(true))
            }
            _ => false,
        })
    };
    let recorded = |abstain: bool, answer: &str| {
        let result = json!({ "callId": "call-1", "name": "search", "kind": "value",
            "output": { "abstain": abstain, "passages": [] } });
        vec![
            event(json!({ "type": "run.started", "runId": "run-1", "agent": "help-desk" })),
            event(json!({ "type": "tool.result", "result": result })),
            event(json!({ "type": "run.finished", "stopReason": "end", "output": answer })),
        ]
    };
    let runs = BTreeMap::from([
        ("office-cat", recorded(true, "Sorry, nothing on that.")),
        ("refund-delay", recorded(true, "Within 14 days.")),
    ]);
    let cases =
        vec![question("office-cat", Some(true), ""), question("refund-delay", Some(false), "")];
    let run = move |case: &EvalCase, _trial: u64| {
        replayed(runs.get(case.id.as_str()).cloned().unwrap_or_default())
    };
    let scorers = vec![abstained_correctly(Arc::new(search_found_nothing))];

    let report =
        block_on(run_golden_set(&GoldenSet::new(cases, run, scorers))).expect("the set runs");

    let row = |id: &str, score: f64| CaseScores {
        case_id: id.to_owned(),
        scores: BTreeMap::from([("abstainedCorrectly".to_owned(), ScoreResult::scored(score))]),
        ..CaseScores::default()
    };
    assert_eq!(report.results, [row("office-cat", 1.0), row("refund-delay", 0.0)]);
}
