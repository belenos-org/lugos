// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/score-answers-against-the-expected-output.test.ts
//!
//! Task: score answers against each case's expected output with cheap heuristics, and add one
//! score computed over the whole golden set. The embedder is the word embedder of `support`,
//! standing in for the reference's `hashEmbedder` until `lugos-rag` brings it (M15 T21b).

mod support;

use futures::executor::block_on;
use futures::future::{FutureExt, ready};
use futures::stream::{self, StreamExt};
use lugos_evals::{
    EvalCase, Expected, GoldenSet, NotScoredCode, Outcome, RunEvents, ScoreResult, SummaryInput,
    SummaryScorer, ThresholdCheck, check_thresholds, define_summary_scorer, embedding_similarity,
    exact_match, includes, json_match, regex_match, run_golden_set,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use support::{WordEmbedder, event};

fn cases() -> Vec<EvalCase> {
    let expecting = |id: &str, output: Value| {
        let mut case = EvalCase::new(id);
        case.expected = Some(Expected { output: Some(output), ..Expected::default() });
        case
    };
    vec![
        expecting("refunds", json!("within 14 days")),
        expecting("order", json!({ "status": "shipped", "updatedAt": "2026-12-01" })),
        EvalCase::new("chitchat"),
    ]
}

fn recorded(case: &EvalCase, _trial: u64) -> Result<RunEvents, lugos_core::LugosError> {
    let output = match case.id.as_str() {
        "refunds" => "Refunds are paid within 14 days.",
        "order" => r#"{"status":"shipped","updatedAt":"2026-12-03"}"#,
        _ => "Hello!",
    };
    let run_id = format!("run-{}", case.id);
    Ok(stream::iter([
        event(json!({ "type": "run.started", "runId": run_id, "agent": "help-desk" })),
        event(json!({ "type": "run.finished", "stopReason": "end", "output": output })),
    ])
    .boxed())
}

/// given cases with an expected text, an expected object and none, when the heuristic scorers
/// run, then each scores what it compares and a case without an expected output is not scored
#[test]
fn heuristics_score_what_they_compare() {
    let mut shape = regex_match();
    shape.name = "shape".to_owned();
    let scorers = vec![
        exact_match(),
        includes(),
        // A timestamp changes on every run: leave it out of the comparison.
        json_match(vec!["updatedAt".to_owned()]),
        shape,
        embedding_similarity(Arc::new(WordEmbedder { dimensions: 64 })),
    ];

    let report = block_on(run_golden_set(&GoldenSet::new(cases(), recorded, scorers)))
        .expect("the set runs");

    let scores = |row: usize, name: &str| report.results[row].scores[name].clone();
    // Not the same text, but it contains the expected one, which also matches as a pattern.
    assert_eq!(scores(0, "exactMatch"), ScoreResult::scored(0.0));
    assert_eq!(scores(0, "includes"), ScoreResult::scored(1.0));
    assert_eq!(scores(0, "jsonMatch"), ScoreResult::scored(0.0));
    assert_eq!(scores(0, "shape"), ScoreResult::scored(1.0));
    assert_eq!(scores(1, "exactMatch"), ScoreResult::scored(0.0));
    assert_eq!(scores(1, "jsonMatch"), ScoreResult::scored(1.0));
    assert!(matches!(
        scores(2, "exactMatch").outcome,
        Outcome::NotScored { code: Some(NotScoredCode::NotApplicable), .. }
    ));
    let similarity = scores(0, "embeddingSimilarity").score().expect("scored");
    assert!(similarity > 0.5, "{similarity}");
}

/// given a summary scorer counting the cases whose answer cites a number, when the golden set
/// runs, then its score is in report.summaries and can gate CI like any scorer
#[test]
fn a_summary_scorer_gates_ci_like_any_scorer() {
    let cites_number: SummaryScorer =
        define_summary_scorer("citesNumber", |runs: &[SummaryInput]| {
            let digit = |run: &&SummaryInput| {
                let output =
                    run.run.result.output.as_ref().and_then(Value::as_str).unwrap_or_default();
                output.chars().any(|c| c.is_ascii_digit())
            };
            #[allow(clippy::cast_precision_loss)]
            let share = runs.iter().filter(digit).count() as f64 / runs.len() as f64;
            ready(Ok(ScoreResult::scored(share))).boxed()
        })
        .expect("a named summary scorer");
    let mut set = GoldenSet::new(cases(), recorded, vec![exact_match()]);
    set.summary_scorers = Some(vec![cites_number]);

    let report = block_on(run_golden_set(&set)).expect("the set runs");

    let expected = BTreeMap::from([("citesNumber".to_owned(), ScoreResult::scored(2.0 / 3.0))]);
    assert_eq!(report.summaries, Some(expected));
    let minimums = BTreeMap::from([("citesNumber".to_owned(), 0.5)]);
    assert_eq!(
        check_thresholds(&report, &minimums).expect("known names"),
        [ThresholdCheck {
            scorer: "citesNumber".to_owned(),
            minimum: 0.5,
            mean: Some(2.0 / 3.0),
            passed: true,
            reason: None,
        }]
    );
}
