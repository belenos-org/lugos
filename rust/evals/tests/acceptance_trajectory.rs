// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/trajectory.test.ts
//!
//! FR-EVL6: the trajectory decision table of the M11 specification (plan.md), one row per case,
//! scored by trajectory_match through the crate's public API (ADR 0014, section 4).

use futures::executor::block_on;
use lugos_core::AgentEvent;
use lugos_evals::{
    ArgsMode, ArgsRule, EvalCase, Expected, NotScoredCode, Outcome, ScoreResult, ScorerInput,
    TrajectoryEntry, TrajectoryOptions, TrajectoryOrder, trajectory_match,
};
use serde_json::{Value, json};
use std::sync::Arc;

/// `a(1)` as an expected entry: the tool name and its parsed arguments.
fn e(name: &str, input: Value) -> TrajectoryEntry {
    TrajectoryEntry::Input { name: name.to_owned(), input }
}

/// `a(1)` as an actual tool call: the arguments as the model sent them, JSON text.
fn c(name: &str, input: Value) -> (String, String) {
    (name.to_owned(), input.to_string())
}

fn event(value: Value) -> AgentEvent {
    serde_json::from_value(value).expect("an event")
}

fn score(
    options: TrajectoryOptions,
    expected: Option<Vec<TrajectoryEntry>>,
    actual: &[(String, String)],
) -> ScoreResult {
    let mut events = vec![event(json!({ "type": "run.started", "runId": "r", "agent": "a" }))];
    for (index, (name, input)) in actual.iter().enumerate() {
        let call = json!({ "callId": format!("c{index}"), "name": name, "input": input });
        events.push(event(json!({ "type": "tool.call", "call": call })));
    }
    events.push(event(json!({ "type": "run.finished", "stopReason": "end", "output": "done" })));
    let mut case = EvalCase::new("case");
    if let Some(trajectory) = expected {
        case.expected = Some(Expected { trajectory: Some(trajectory), ..Expected::default() });
    }
    block_on(trajectory_match(options).score(&ScorerInput::new(case, events))).expect("a result")
}

/// A row of the table: its number, the options, the expected and actual calls, the score.
type Row = (u32, TrajectoryOptions, Vec<TrajectoryEntry>, Vec<(String, String)>, f64);

fn options(order: TrajectoryOrder, args: ArgsMode) -> TrajectoryOptions {
    let mut options = TrajectoryOptions::new(order);
    options.args = args;
    options
}

fn with_tool(mut options: TrajectoryOptions, tool: &str, rule: ArgsRule) -> TrajectoryOptions {
    options.tools.insert(tool.to_owned(), rule);
    options
}

/// FR-EVL6: given row ${row} of the trajectory decision table, when trajectoryMatch scores it, then
/// the score is ${value}
#[test]
fn each_row_of_the_decision_table_gives_its_score() {
    use ArgsMode::{Exact, Ignore, Partial};
    use TrajectoryOrder::{AnyOrder, Includes, OnlyExpected, Same};
    let same_id: ArgsRule = ArgsRule::Compare(Arc::new(|actual: &Value, expected: &Value| {
        actual.is_object() && expected.is_object() && actual.get("id") == expected.get("id")
    }));
    let rows: Vec<Row> = vec![
        (
            1,
            options(Same, Exact),
            vec![e("a", json!(1)), e("b", json!(2))],
            vec![c("a", json!(1)), c("b", json!(2))],
            1.0,
        ),
        (
            2,
            options(Same, Exact),
            vec![e("a", json!(1)), e("b", json!(2))],
            vec![c("b", json!(2)), c("a", json!(1))],
            0.0,
        ),
        (
            3,
            options(AnyOrder, Exact),
            vec![e("a", json!(1)), e("b", json!(2))],
            vec![c("b", json!(2)), c("a", json!(1))],
            1.0,
        ),
        (
            4,
            options(AnyOrder, Exact),
            vec![e("a", json!(1))],
            vec![c("a", json!(1)), c("a", json!(1))],
            0.0,
        ),
        (
            5,
            options(Includes, Exact),
            vec![e("a", json!(1))],
            vec![c("c", json!({})), c("a", json!(1)), c("d", json!({}))],
            1.0,
        ),
        (
            6,
            options(Includes, Exact),
            vec![e("a", json!(1)), e("a", json!(1))],
            vec![c("a", json!(1))],
            0.0,
        ),
        (
            7,
            options(OnlyExpected, Exact),
            vec![e("a", json!(1)), e("b", json!(2))],
            vec![c("a", json!(1))],
            1.0,
        ),
        (
            8,
            options(OnlyExpected, Exact),
            vec![e("a", json!(1))],
            vec![c("a", json!(1)), c("c", json!({}))],
            0.0,
        ),
        (9, options(Same, Ignore), vec![e("a", json!(1))], vec![c("a", json!(9))], 1.0),
        (
            10,
            options(Same, Partial),
            vec![e("a", json!({ "x": 1 }))],
            vec![c("a", json!({ "x": 1, "y": 2 }))],
            1.0,
        ),
        (
            11,
            options(Same, Partial),
            vec![e("a", json!({ "x": [1] }))],
            vec![c("a", json!({ "x": [1, 2] }))],
            0.0,
        ),
        (
            12,
            options(Includes, Partial),
            vec![e("a", json!({ "x": 1 })), e("a", json!({ "y": 2 }))],
            vec![c("a", json!({ "x": 1, "y": 2 })), c("a", json!({ "x": 1 }))],
            1.0,
        ),
        (
            13,
            options(Same, Exact),
            vec![TrajectoryEntry::Raw { name: "a".to_owned(), raw: "abc".to_owned() }],
            vec![c("a", json!("abc"))],
            0.0,
        ),
        (
            14,
            with_tool(options(Same, Exact), "a", ArgsRule::Mode(Ignore)),
            vec![e("a", json!(1)), e("b", json!(2))],
            vec![c("a", json!(9)), c("b", json!(2))],
            1.0,
        ),
        (
            15,
            with_tool(options(Same, Exact), "a", same_id),
            vec![e("a", json!({ "id": 1, "t": 2 }))],
            vec![c("a", json!({ "id": 1, "t": 3 }))],
            1.0,
        ),
        (
            16,
            options(Same, Partial),
            vec![e("a", json!({ "o": { "x": 1 } }))],
            vec![c("a", json!({ "o": { "x": 1, "y": 2 } }))],
            1.0,
        ),
        (
            17,
            options(OnlyExpected, Exact),
            vec![e("a", json!(1))],
            vec![c("a", json!(1)), c("a", json!(1))],
            0.0,
        ),
        (18, options(Same, Exact), vec![], vec![], 1.0),
    ];
    for (row, options, expected, actual, value) in rows {
        assert_eq!(
            score(options, Some(expected), &actual),
            ScoreResult::scored(value),
            "row {row}"
        );
    }
}

/// FR-EVL6: given a case without an expected trajectory, when trajectoryMatch scores it, then it is
/// not scored with code not_applicable, while an override still wins over the global mode
#[test]
fn a_case_without_a_trajectory_is_not_scored_and_an_override_wins() {
    let missing = score(TrajectoryOptions::new(TrajectoryOrder::Same), None, &[c("a", json!(1))]);

    assert!(matches!(
        missing.outcome,
        Outcome::NotScored { code: Some(NotScoredCode::NotApplicable), .. }
    ));
    // Row 14 again with the global mode the override replaces: exact alone would give 0.
    let exact = TrajectoryOptions::new(TrajectoryOrder::Same);
    assert_eq!(
        score(exact, Some(vec![e("a", json!(1))]), &[c("a", json!(9))]),
        ScoreResult::scored(0.0)
    );
    let overridden = with_tool(
        options(TrajectoryOrder::Same, ArgsMode::Ignore),
        "a",
        ArgsRule::Mode(ArgsMode::Exact),
    );
    assert_eq!(
        score(overridden, Some(vec![e("a", json!(1))]), &[c("a", json!(9))]),
        ScoreResult::scored(0.0)
    );
}
