// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/run-a-golden-set-and-read-its-report.test.ts
//!
//! Task: run every case of a golden set through the agent and read the JSON report: how it
//! counts scored and not-scored cases, and the mistakes it refuses.

mod support;

use futures::executor::block_on;
use futures::future::{FutureExt, ready};
use futures::stream::{self, StreamExt};
use lugos_core::{AgentEvent, ErrorCode, LugosError, RunOptions};
use lugos_evals::{
    CaseScores, EvalCase, Expected, GoldenSet, GoldenSetReport, RunEvents, ScoreResult, Scorer,
    ScorerSummary, define_scorer, run_golden_set,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use support::{after, event, replayed, replying};

// The application's case: an `EvalCase` with its own field `question` in `fields`.
fn question(id: &str, question: &str, expected: Option<&str>) -> EvalCase {
    let mut case = EvalCase::new(id);
    case.fields.insert("question".to_owned(), json!(question));
    case.expected =
        expected.map(|output| Expected { output: Some(json!(output)), ..Expected::default() });
    case
}

fn cases() -> Vec<EvalCase> {
    vec![
        question("refund-delay", "When are refunds paid?", Some("Within 14 days.")),
        question("opening-hours", "When do you open?", Some("At 9.")),
        question("office-cat", "Which colour is the office cat?", None),
    ]
}

// Each case gets a fresh agent on a scripted model, offline and deterministic.
fn run_case(case: &EvalCase, _trial: u64) -> Result<RunEvents, LugosError> {
    let reply = match case.id.as_str() {
        "refund-delay" => "Within 14 days.",
        "opening-hours" => "At 10.",
        _ => "I do not know.",
    };
    let question = case.fields["question"].as_str().unwrap_or_default().to_owned();
    let agent = replying(reply, Some((30, 6)), &case.id, 2);
    Ok(agent.run(question, RunOptions::default())?.boxed())
}

// Exact match against the expected answer; a case without an expectation is not scored.
fn exact_answer() -> Scorer {
    define_scorer("exactAnswer", |input| {
        let expected = input.case.expected.as_ref().and_then(|expected| expected.output.as_ref());
        let result = match expected {
            None => ScoreResult::not_scored("no expected answer"),
            Some(expected) => {
                ScoreResult::scored(if input.result.output.as_ref() == Some(expected) {
                    1.0
                } else {
                    0.0
                })
            }
        };
        ready(Ok(result)).boxed()
    })
    .expect("a named scorer")
}

// A scorer that reads the events of the run: did the agent answer in a single step?
fn one_step() -> Scorer {
    define_scorer("oneStep", |input| {
        let steps =
            input.events.iter().filter(|e| matches!(e, AgentEvent::StepStarted { .. })).count();
        ready(Ok(ScoreResult::scored(if steps == 1 { 1.0 } else { 0.0 }))).boxed()
    })
    .expect("a named scorer")
}

/// given three cases, two of them with an expected answer, when runGoldenSet runs them through
/// the agent, then the report gives each scorer its mean over scored cases only, counts the
/// not-scored case apart and keeps one row per case in case order
#[test]
fn the_report_counts_scored_and_not_scored_cases() {
    let set = GoldenSet::new(cases(), run_case, vec![exact_answer(), one_step()]);

    let report: GoldenSetReport = block_on(run_golden_set(&set)).expect("the set runs");

    assert_eq!(report.cases, 3);
    // exactAnswer: (1 + 0) / 2 scored cases; office-cat is not scored, never counted as 0.
    assert_eq!(
        report.scorers,
        BTreeMap::from([
            ("exactAnswer".to_owned(), ScorerSummary { mean: Some(0.5), scored: 2, not_scored: 1 }),
            ("oneStep".to_owned(), ScorerSummary { mean: Some(1.0), scored: 3, not_scored: 0 }),
        ])
    );
    let row = |id: &str, exact: ScoreResult| CaseScores {
        case_id: id.to_owned(),
        scores: BTreeMap::from([
            ("exactAnswer".to_owned(), exact),
            ("oneStep".to_owned(), ScoreResult::scored(1.0)),
        ]),
        ..CaseScores::default()
    };
    assert_eq!(
        report.results,
        [
            row("refund-delay", ScoreResult::scored(1.0)),
            row("opening-hours", ScoreResult::scored(0.0)),
            row("office-cat", ScoreResult::not_scored("no expected answer")),
        ]
    );
    // The report is plain JSON: store it as a build artefact and compare it between versions.
    let text = serde_json::to_string(&report).expect("JSON");
    assert_eq!(serde_json::from_str::<GoldenSetReport>(&text).expect("a report"), report);
}

/// given recorded events instead of a live agent, when runGoldenSet scores them, then each scorer
/// receives the case, every event and the RunResult folded from them
#[test]
fn recorded_events_are_scored_with_their_folded_result() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    let recorded = define_scorer("recorded", move |input| {
        let types: Vec<Value> = input.events.iter().map(|e| json!(e)["type"].clone()).collect();
        log.lock()
            .expect("the log")
            .push(json!({ "case": input.case, "types": types, "output": input.result.output }));
        ready(Ok(ScoreResult::scored(1.0))).boxed()
    })
    .expect("a named scorer");
    // Any stream of events works: events read back from a log, or a generator.
    let run = |_case: &EvalCase, _trial: u64| {
        replayed(vec![
            event(json!({ "type": "run.started", "runId": "run-1", "agent": "help-desk" })),
            event(
                json!({ "type": "run.finished", "stopReason": "end", "output": "Recorded answer." }),
            ),
        ])
    };

    let report =
        block_on(run_golden_set(&GoldenSet::new(vec![EvalCase::new("q1")], run, vec![recorded])))
            .expect("the set runs");

    assert_eq!(
        *seen.lock().expect("the log"),
        [json!({ "case": { "id": "q1" }, "types": ["run.started", "run.finished"],
            "output": "Recorded answer." })]
    );
    assert_eq!(
        report.scorers["recorded"],
        ScorerSummary { mean: Some(1.0), scored: 1, not_scored: 0 }
    );
}

/// given a scorer that never scores and an empty golden set, when runGoldenSet runs them, then
/// the mean is null rather than 0
#[test]
fn a_scorer_that_never_scores_has_a_null_mean() {
    let never_scored = || {
        define_scorer("judge", |_| ready(Ok(ScoreResult::not_scored("no judge model"))).boxed())
            .expect("a named scorer")
    };

    let unscored =
        block_on(run_golden_set(&GoldenSet::new(cases(), run_case, vec![never_scored()])))
            .expect("the set runs");
    let empty = block_on(run_golden_set(&GoldenSet::new(vec![], run_case, vec![never_scored()])))
        .expect("the set runs");

    assert_eq!(unscored.scorers["judge"], ScorerSummary { mean: None, scored: 0, not_scored: 3 });
    assert_eq!(
        json!(empty),
        json!({ "cases": 0, "scorers": { "judge": { "mean": null, "scored": 0, "notScored": 0 } },
            "results": [] })
    );
}

/// given an asynchronous run function, when runGoldenSet runs three cases, then each case
/// finishes before the next one starts, so a shared store or a rate-limited model sees one run at
/// a time
#[test]
fn runs_go_one_at_a_time_by_default() {
    let log = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = Arc::clone(&log);
    let run = move |case: &EvalCase, trial: u64| {
        let (start, end, id) = (Arc::clone(&seen), Arc::clone(&seen), case.id.clone());
        let events = run_case(case, trial)?;
        let begin = stream::once(async move {
            start.lock().expect("the log").push(format!("start {id}"));
            // Stands in for a model call or a store read that takes time.
            after(1).await;
        });
        let id = case.id.clone();
        let finish =
            stream::once(async move { end.lock().expect("the log").push(format!("end {id}")) });
        let run = begin
            .filter_map(|()| ready(None))
            .chain(events)
            .chain(finish.filter_map(|()| ready(None)));
        Ok(run.boxed())
    };

    block_on(run_golden_set(&GoldenSet::new(cases(), run, vec![one_step()])))
        .expect("the set runs");

    assert_eq!(
        *log.lock().expect("the log"),
        [
            "start refund-delay",
            "end refund-delay",
            "start opening-hours",
            "end opening-hours",
            "start office-cat",
            "end office-cat",
        ]
    );
}

/// given two cases with the same id, or two scorers with the same name, when runGoldenSet starts,
/// then it rejects with LugosConfigError before running any case
#[test]
fn repeated_ids_or_names_are_refused_before_any_run() {
    let runs = Arc::new(Mutex::new(0));
    let count = Arc::clone(&runs);
    let counted = move |case: &EvalCase, trial: u64| {
        *count.lock().expect("the count") += 1;
        run_case(case, trial)
    };
    let mut repeated = cases();
    repeated.push(question("refund-delay", "Again?", Some("Within 14 days.")));

    let error =
        block_on(run_golden_set(&GoldenSet::new(repeated, counted.clone(), vec![exact_answer()])))
            .expect_err("a repeated case id");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    let error = block_on(run_golden_set(&GoldenSet::new(
        cases(),
        counted,
        vec![exact_answer(), exact_answer()],
    )))
    .expect_err("a repeated scorer name");
    assert_eq!(error.message, "scorer exactAnswer appears twice");
    assert_eq!(*runs.lock().expect("the count"), 0);
}
