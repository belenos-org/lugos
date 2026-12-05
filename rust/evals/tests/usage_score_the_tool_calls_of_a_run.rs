// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/score-the-tool-calls-of-a-run.test.ts
//!
//! Task: check which tools an agent calls, and with which arguments, against what a case
//! expects.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, LugosError};
use lugos_evals::{
    ArgsMode, ArgsRule, EvalCase, Expected, GoldenSet, NotScoredCode, RunEvents, ScoreResult,
    ScorerSummary, TrajectoryEntry, TrajectoryOptions, TrajectoryOrder, run_golden_set,
    trajectory_match,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use support::{event, replayed};

// Recorded runs: the tool calls each case made, as the model sent them (JSON text).
fn recorded(case: &EvalCase, _trial: u64) -> Result<RunEvents, LugosError> {
    let calls: &[(&str, &str)] = if case.id == "book-trip" {
        &[
            ("weather", r#"{"city":"Lyon"}"#),
            ("search_flights", r#"{"to":"LYS","date":"2026-12-24","seat":"aisle"}"#),
        ]
    } else {
        &[]
    };
    let mut events: Vec<AgentEvent> = vec![event(
        json!({ "type": "run.started", "runId": format!("run-{}", case.id), "agent": "travel" }),
    )];
    for (index, (name, input)) in calls.iter().enumerate() {
        let call = json!({ "callId": format!("c{index}"), "name": name, "input": input });
        events.push(event(json!({ "type": "tool.call", "call": call })));
    }
    events.push(event(json!({ "type": "run.finished", "stopReason": "end", "output": "Booked." })));
    replayed(events)
}

// What the case expects: the flight search must happen, with the right destination and date;
// other arguments and other tools do not matter.
fn cases() -> Vec<EvalCase> {
    let flight = TrajectoryEntry::Input {
        name: "search_flights".to_owned(),
        input: json!({ "to": "LYS", "date": "2026-12-24" }),
    };
    let mut book = EvalCase::new("book-trip");
    book.expected = Some(Expected { trajectory: Some(vec![flight]), ..Expected::default() });
    vec![book, EvalCase::new("no-tools")]
}

/// given a run with an extra tool call and extra arguments, when trajectoryMatch scores it with
/// includes and partial arguments, then it scores 1, and a case without an expected trajectory is
/// not scored
#[test]
fn includes_and_partial_arguments_score_an_extra_call_1() {
    let mut options = TrajectoryOptions::new(TrajectoryOrder::Includes);
    options.args = ArgsMode::Partial;

    let report = block_on(run_golden_set(&GoldenSet::new(
        cases(),
        recorded,
        vec![trajectory_match(options)],
    )))
    .expect("the set runs");

    assert_eq!(report.results[0].scores["trajectoryMatch"], ScoreResult::scored(1.0));
    assert_eq!(
        report.results[1].scores["trajectoryMatch"],
        ScoreResult::not_scored("case no-tools has no expected trajectory")
            .with_code(NotScoredCode::NotApplicable)
    );
    // Not scored is never 0: the mean is over scored cases only.
    assert_eq!(
        report.scorers["trajectoryMatch"],
        ScorerSummary { mean: Some(1.0), scored: 1, not_scored: 1 }
    );
}

/// given a date the model may write in another format, when a tool override compares it with a
/// function, then that rule wins over the global argument mode
#[test]
fn a_tool_override_wins_over_the_global_mode() {
    let same_day = ArgsRule::Compare(Arc::new(|actual: &Value, expected: &Value| {
        actual.to_string().contains("2026-12-24") && expected.to_string().contains("LYS")
    }));
    let mut strict = TrajectoryOptions::new(TrajectoryOrder::Includes);
    strict.args = ArgsMode::Exact;
    let mut lenient = strict.clone();
    lenient.tools.insert("search_flights".to_owned(), same_day);
    let mut lenient = trajectory_match(lenient);
    lenient.name = "trajectoryMatchLenient".to_owned();

    let set =
        GoldenSet::new(cases()[..1].to_vec(), recorded, vec![trajectory_match(strict), lenient]);
    let report = block_on(run_golden_set(&set)).expect("the set runs");

    assert_eq!(
        report.results[0].scores,
        BTreeMap::from([
            ("trajectoryMatch".to_owned(), ScoreResult::scored(0.0)),
            ("trajectoryMatchLenient".to_owned(), ScoreResult::scored(1.0)),
        ])
    );
}
