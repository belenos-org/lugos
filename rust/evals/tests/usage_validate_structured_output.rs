// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/validate-structured-output.test.ts
//!
//! Task: check that every answer of a golden set has the structure the application expects. A
//! schema is the core's `OutputCheck`: a serde type through `OutputSchema::of`, or the
//! application's own validator.

mod support;

use futures::executor::block_on;
use futures::future::FutureExt;
use futures::stream::{self, StreamExt};
use lugos_core::{ErrorCode, OutputCheck, OutputSchema};
use lugos_evals::{
    EvalCase, GoldenSet, RunEvents, ScoreResult, ScorerSummary, define_scorer, run_golden_set,
    schema_valid,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use support::event;

// Any validator: a serde type here, or the application's own check.
#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    answer: String,
    sources: Vec<String>,
}

fn answer() -> OutputCheck {
    OutputSchema::of::<Answer>(serde_json::Map::new()).check
}

// The recorded runs of each case: one structured answer, one plain text.
fn recorded(case: &EvalCase, _trial: u64) -> Result<RunEvents, lugos_core::LugosError> {
    let output = match case.id.as_str() {
        "structured" => json!({ "answer": "Within 14 days.", "sources": ["refunds#0"] }),
        _ => json!("Within 14 days."),
    };
    Ok(stream::iter([
        event(json!({ "type": "run.started", "runId": format!("run-{}", case.id), "agent": "help-desk" })),
        event(json!({ "type": "run.finished", "stopReason": "end", "output": output })),
    ])
    .boxed())
}

fn cases(ids: &[&str]) -> Vec<EvalCase> {
    ids.iter().map(|id| EvalCase::new(*id)).collect()
}

/// FR-SC4: given outputs valid and invalid against a schema, when schemaValid scores them, then a
/// valid output scores 1 and an invalid one 0
#[test]
fn a_valid_output_scores_1_and_an_invalid_one_0() {
    let set = GoldenSet::new(
        cases(&["structured", "plain-text"]),
        recorded,
        vec![schema_valid(answer())],
    );

    let report = block_on(run_golden_set(&set)).expect("the set runs");

    let rows: Vec<(&str, &ScoreResult)> = report
        .results
        .iter()
        .map(|row| (row.case_id.as_str(), &row.scores["schemaValid"]))
        .collect();
    assert_eq!(
        rows,
        [("structured", &ScoreResult::scored(1.0)), ("plain-text", &ScoreResult::scored(0.0))]
    );
}

/// given a hand-written asynchronous validator with the Standard Schema shape, when schemaValid
/// scores runs with it, then it is used as is; a second schemaValid in the same set is refused
/// unless renamed
#[test]
fn a_hand_written_validator_is_used_as_is() {
    // The check returns a future, as the core's `OutputCheck` does: the scorer awaits it.
    let non_empty_text: OutputCheck = Arc::new(|value: Value| {
        async move {
            let valid = value.as_str().is_some_and(|text| !text.is_empty());
            Ok(if valid { Ok(value) } else { Err(vec!["a non-empty text".to_owned()]) })
        }
        .boxed()
    });

    let set = GoldenSet::new(
        cases(&["structured", "plain-text"]),
        recorded,
        vec![schema_valid(Arc::clone(&non_empty_text))],
    );
    let report = block_on(run_golden_set(&set)).expect("the set runs");
    assert_eq!(
        report.scorers["schemaValid"],
        ScorerSummary { mean: Some(0.5), scored: 2, not_scored: 0 }
    );

    // Each scorer is a column named after it: two schemaValid scorers in one set would merge.
    let both = vec![schema_valid(answer()), schema_valid(Arc::clone(&non_empty_text))];
    let error = block_on(run_golden_set(&GoldenSet::new(cases(&["structured"]), recorded, both)))
        .expect_err("a repeated name");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    // To check two schemas, give the second its own name with define_scorer.
    let text_valid = schema_valid(non_empty_text);
    let text_valid =
        define_scorer("textValid", move |input| text_valid.score(input)).expect("a named scorer");
    let set =
        GoldenSet::new(cases(&["structured"]), recorded, vec![schema_valid(answer()), text_valid]);
    let both = block_on(run_golden_set(&set)).expect("the set runs");
    let expected = BTreeMap::from([
        ("schemaValid".to_owned(), ScoreResult::scored(1.0)),
        ("textValid".to_owned(), ScoreResult::scored(0.0)),
    ]);
    assert_eq!(both.results[0].scores, expected);
}
