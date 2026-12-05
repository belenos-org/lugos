// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/trials.test.ts
//!
//! Trials, concurrency, errors and summaries of `run_golden_set` (ADR 0014, sections 7 and 10):
//! FR-EVL13 to FR-EVL15 and FR-EVL23. The statistics are checked against the reference values of
//! ADR 0014, section 7, written here as constants and never computed by the code under test.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::ready;
use futures::stream::{self, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, Budget, ErrorCode, LugosError, ModelStreamPart, RunOptions,
    define_agent,
};
use lugos_evals::{
    EvalCase, GoldenSet, NotScoredCode, RunEvents, ScoreResult, Scorer, ThresholdCheck,
    check_thresholds, define_scorer, define_summary_scorer, format_report, run_golden_set,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{after, event};

// Reference values of ADR 0014, section 7.
const PASS_AT_2_N5_C2: f64 = 0.7;
const PASS_HAT_2_N5_C2: f64 = 0.1;
const WILSON_8_OF_10: [f64; 2] = [0.4902, 0.9433];
const VARIANCE_1011: (f64, f64) = (0.75, 0.25);
const SE_OF_1_05_0: (f64, f64) = (0.5, 0.288_675);

fn close(actual: f64, expected: f64, digits: i32) -> bool {
    (actual - expected).abs() < 10f64.powi(-digits) / 2.0
}

/// The events of a recorded run whose output names its case and trial, so a scorer can look its
/// score up.
fn recorded_events(case: &EvalCase, trial: u64) -> Vec<AgentEvent> {
    vec![
        event(
            json!({ "type": "run.started", "runId": format!("{}-{trial}", case.id), "agent": "a" }),
        ),
        event(json!({
            "type": "run.finished", "stopReason": "end", "output": format!("{}:{trial}", case.id)
        })),
    ]
}

fn recorded(case: &EvalCase, trial: u64) -> Result<RunEvents, LugosError> {
    Ok(stream::iter(recorded_events(case, trial)).boxed())
}

/// A scorer reading each trial's score from a table; `None` means not scored.
fn table_scorer(table: &[(&str, &[Option<f64>])]) -> Scorer {
    let table: BTreeMap<String, Vec<Option<f64>>> =
        table.iter().map(|(id, scores)| ((*id).to_owned(), scores.to_vec())).collect();
    define_scorer("quality", move |input| {
        let output = input.result.output.as_ref().and_then(Value::as_str).unwrap_or_default();
        let (id, trial) = output.split_once(':').unwrap_or((output, "0"));
        let value =
            table.get(id).and_then(|scores| scores.get(trial.parse::<usize>().ok()?)?.as_ref());
        let result = match value {
            Some(score) => ScoreResult::scored(*score),
            None => ScoreResult::not_scored(format!("no score for {id}")),
        };
        ready(Ok(result)).boxed()
    })
    .expect("a named scorer")
}

fn cases_of(ids: &[&str]) -> Vec<EvalCase> {
    ids.iter().map(|id| EvalCase::new(*id)).collect()
}

/// FR-EVL13: given runGoldenSet with trials 5, when it runs, then each case runs 5 times and the
/// per-case and suite statistics equal the reference values; trials 1 passed explicitly gives a
/// Wilson interval, more trials none, and no option no suite
#[test]
fn trials_give_the_reference_statistics() {
    let runs = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&runs);
    let counted = move |case: &EvalCase, trial: u64| {
        seen.lock().expect("the log").push(format!("{}:{trial}", case.id));
        recorded(case, trial)
    };
    let one = [Some(1.0), Some(1.0), Some(0.0), Some(0.0), Some(0.0)];
    let mut set = GoldenSet::new(cases_of(&["a"]), counted, vec![table_scorer(&[("a", &one)])]);
    set.trials = Some(5);
    let pass_at = block_on(run_golden_set(&set)).expect("the set runs");
    assert_eq!(*runs.lock().expect("the log"), ["a:0", "a:1", "a:2", "a:3", "a:4"]);
    let suite_a = &pass_at.suite.as_ref().expect("a suite")["quality"];
    assert!(close(suite_a.pass_at_k[1].expect("pass@2"), PASS_AT_2_N5_C2, 12));
    assert!(close(suite_a.pass_hat_k[1].expect("pass^2"), PASS_HAT_2_N5_C2, 12));
    assert_eq!(suite_a.pass_at_k.len(), 5);
    assert_eq!(suite_a.wilson, None);
    assert_eq!(pass_at.results[0].trials.as_ref().map(Vec::len), Some(5));

    let b = [Some(1.0), Some(0.0), Some(1.0), Some(1.0), None];
    let mut set = GoldenSet::new(
        cases_of(&["b", "c"]),
        recorded,
        vec![table_scorer(&[("b", &b), ("c", &[None, None, None, None, None])])],
    );
    set.trials = Some(5);
    let per_case = block_on(run_golden_set(&set)).expect("the set runs");
    let (stats_b, stats_c) = (&per_case.results[0].stats, &per_case.results[1].stats);
    let (mean, variance) = VARIANCE_1011;
    assert_eq!(
        json!(stats_b.as_ref().expect("stats")["quality"]),
        json!({ "n": 4, "passes": 3, "flaky": true, "mean": mean, "variance": variance })
    );
    assert_eq!(per_case.results[0].scores["quality"], ScoreResult::scored(mean));
    assert_eq!(
        json!(stats_c.as_ref().expect("stats")["quality"]),
        json!({ "n": 0, "passes": 0, "mean": null, "variance": null, "flaky": false })
    );
    // A case whose trials are all not scored keeps its last trial's result.
    assert_eq!(per_case.results[1].scores["quality"], ScoreResult::not_scored("no score for c"));
    // pass@5 needs a case with 5 scored trials: b has 4 and c none.
    assert_eq!(per_case.suite.as_ref().expect("a suite")["quality"].pass_at_k[4], None);

    let mut set = GoldenSet::new(
        cases_of(&["x", "y", "z"]),
        recorded,
        vec![table_scorer(&[
            ("x", &[Some(1.0), Some(1.0)]),
            ("y", &[Some(1.0), Some(0.0)]),
            ("z", &[Some(0.0), Some(0.0)]),
        ])],
    );
    set.trials = Some(2);
    let suite = block_on(run_golden_set(&set)).expect("the set runs");
    let quality = &suite.suite.as_ref().expect("a suite")["quality"];
    assert!(close(quality.mean.expect("a mean"), SE_OF_1_05_0.0, 12));
    assert!(close(quality.standard_error.expect("a standard error"), SE_OF_1_05_0.1, 6));

    let ids: Vec<String> = (0..10).map(|index| format!("q{index}")).collect();
    let ten = cases_of(&ids.iter().map(String::as_str).collect::<Vec<_>>());
    let (pass, fail) = ([Some(1.0)], [Some(0.0)]);
    let table: Vec<(&str, &[Option<f64>])> = ids
        .iter()
        .enumerate()
        .map(|(index, id)| (id.as_str(), if index < 8 { &pass[..] } else { &fail[..] }))
        .collect();
    let mut set = GoldenSet::new(ten.clone(), recorded, vec![table_scorer(&table)]);
    set.trials = Some(1);
    let wilson = block_on(run_golden_set(&set)).expect("the set runs");
    let [low, high] = wilson.suite.as_ref().expect("a suite")["quality"].wilson.expect("Wilson");
    assert!(close(low, WILSON_8_OF_10[0], 4) && close(high, WILSON_8_OF_10[1], 4));

    let plain = block_on(run_golden_set(&GoldenSet::new(ten, recorded, vec![table_scorer(&[])])))
        .expect("the set runs");
    assert_eq!(plain.suite, None);
    assert_eq!(
        json!(plain.results[0]),
        json!({ "caseId": "q0", "scores": { "quality": { "notScored": "no score for q0" } } })
    );
}

/// FR-EVL14: given the same golden set with concurrency 4 and 16, runs finishing in reverse order
/// and an id source per case, with runIds, when it runs, then the reports are deep-equal to
/// concurrency 1 and at most concurrency runs or scorings are in flight
#[test]
fn concurrency_keeps_the_report_and_bounds_the_work_in_flight() {
    let ids: Vec<String> = (0..10).map(|index| format!("case-{index}")).collect();
    let cases = cases_of(&ids.iter().map(String::as_str).collect::<Vec<_>>());
    let in_flight = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let (counter, highest) = (Arc::clone(&in_flight), Arc::clone(&most));
    let slow_agent = move |case: &EvalCase, _trial: u64| -> Result<RunEvents, LugosError> {
        let (counter, highest, id) = (Arc::clone(&counter), Arc::clone(&highest), case.id.clone());
        let start = async move {
            let now = counter.fetch_add(1, Ordering::SeqCst) + 1;
            highest.fetch_max(now, Ordering::SeqCst);
            let mut options = AgentOptions::<()>::default();
            options.name = "help-desk".to_owned();
            options.clock = Some(Arc::new(fixed_clock(0, 0)));
            options.ids = Some(Arc::new(sequential_ids(&id)));
            let reply: Vec<ModelStreamPart> = serde_json::from_value(json!([
                { "type": "text-delta", "delta": format!("answer to {id}") },
                { "type": "finish", "finishReason": { "unified": "stop" } },
            ]))
            .expect("parts");
            let agent = define_agent(Arc::new(fake_model(vec![reply])), Budget::new(1), options)
                .expect("an agent");
            // The first case waits longest, so the runs finish in reverse order.
            let index: usize = id["case-".len()..].parse().expect("an index");
            after(200 - 20 * index).await;
            agent.run(id, RunOptions::default()).expect("the run starts")
        };
        Ok(stream::once(start).flatten().boxed())
    };
    let counter = Arc::clone(&in_flight);
    let settled = define_scorer("settled", move |input| {
        let counter = Arc::clone(&counter);
        async move {
            after(3).await;
            counter.fetch_sub(1, Ordering::SeqCst);
            let output = input.result.output.as_ref().and_then(Value::as_str).unwrap_or_default();
            Ok(ScoreResult::scored(if output.ends_with('0') { 1.0 } else { 0.5 }))
        }
        .boxed()
    })
    .expect("a named scorer");
    let mut set = GoldenSet::new(cases, slow_agent, vec![settled]);
    set.run_ids = true;
    let mut report_at = |concurrency: usize| {
        most.store(0, Ordering::SeqCst);
        set.concurrency = concurrency;
        let report = block_on(run_golden_set(&set)).expect("the set runs");
        (report, most.load(Ordering::SeqCst))
    };

    let one = report_at(1);
    let four = report_at(4);
    let sixteen = report_at(16);

    assert_eq!(one.0.results[0].run_id.as_deref(), Some("case-01"));
    assert_eq!(four.0, one.0);
    assert_eq!(sixteen.0, one.0);
    assert_eq!([one.1, four.1, sixteen.1], [1, 4, 10]);
}

/// FR-EVL15: given a raw scorer that throws an Error, then a LugosConfigError, then a run whose
/// iterable throws, when runGoldenSet runs, then the first case is not scored with scorer_failed
/// and the others are scored, and the other two reject after the in-flight runs settle
#[test]
fn a_failing_scorer_is_not_scored_and_a_config_error_or_a_failed_run_rejects() {
    let cases = cases_of(&["a", "b", "c"]);
    let failing = |error: fn() -> LugosError| {
        define_scorer("fragile", move |input| {
            ready(if input.case.id == "a" { Err(error()) } else { Ok(ScoreResult::scored(1.0)) })
                .boxed()
        })
        .expect("a named scorer")
    };
    // A failure of the scorer's own: here, the store it reads.
    let boom = || LugosError::new(ErrorCode::RunStoreFailed, "boom");

    let report =
        block_on(run_golden_set(&GoldenSet::new(cases.clone(), recorded, vec![failing(boom)])))
            .expect("the set runs");
    let scores: Vec<&ScoreResult> =
        report.results.iter().map(|row| &row.scores["fragile"]).collect();
    let failed = ScoreResult::not_scored("boom").with_code(NotScoredCode::ScorerFailed);
    assert_eq!(scores, [&failed, &ScoreResult::scored(1.0), &ScoreResult::scored(1.0)]);

    let log = Arc::new(Mutex::new(Vec::<String>::new()));
    let logged = {
        let log = Arc::clone(&log);
        move |case: &EvalCase, trial: u64| -> Result<RunEvents, LugosError> {
            let (log, id) = (Arc::clone(&log), case.id.clone());
            let events = recorded_events(case, trial);
            let wait = if id == "a" { 0 } else { 50 };
            let end = stream::once(async move {
                log.lock().expect("the log").push(format!("end {id}"));
            });
            let body = stream::once(after(wait)).flat_map(move |()| stream::iter(events.clone()));
            Ok(body.chain(end.filter_map(|()| ready(None))).boxed())
        }
    };
    let mut set = GoldenSet::new(
        cases.clone(),
        logged.clone(),
        vec![failing(|| LugosError::config("bad scorer"))],
    );
    set.concurrency = 3;
    let config_error = block_on(run_golden_set(&set)).expect_err("a config error rejects");
    log.lock().expect("the log").push("rejected".to_owned());
    assert_eq!(config_error.code, ErrorCode::ConfigInvalid);
    assert_eq!(*log.lock().expect("the log"), ["end a", "end b", "end c", "rejected"]);

    log.lock().expect("the log").clear();
    let breaking = move |case: &EvalCase, trial: u64| {
        if case.id == "a" {
            return Err(LugosError::new(ErrorCode::ConversationFailed, "stream lost"));
        }
        logged(case, trial)
    };
    let mut set = GoldenSet::new(cases, breaking, vec![failing(boom)]);
    set.concurrency = 3;
    let broken = block_on(run_golden_set(&set)).expect_err("a failed run rejects");
    log.lock().expect("the log").push("rejected".to_owned());
    assert_eq!(broken.message, "stream lost");
    assert_eq!(*log.lock().expect("the log"), ["end b", "end c", "rejected"]);
}

/// FR-EVL23: given a summary scorer, then one named like a scorer, when runGoldenSet,
/// formatReport and checkThresholds run, then its value is in report.summaries, the Markdown and
/// the threshold check, and a shared name throws LugosConfigError when the run starts
#[test]
fn a_summary_scorer_reaches_the_report_markdown_and_thresholds() {
    let accuracy = define_summary_scorer("accuracy", |runs| {
        let passed = runs.iter().filter(|run| run.scores["quality"].score() == Some(1.0)).count();
        #[allow(clippy::cast_precision_loss)]
        let share = passed as f64 / runs.len() as f64;
        ready(Ok(ScoreResult::scored(share))).boxed()
    })
    .expect("a named summary scorer");
    let quality = || table_scorer(&[("a", &[Some(1.0)]), ("b", &[Some(1.0)]), ("c", &[Some(0.0)])]);
    let mut set = GoldenSet::new(cases_of(&["a", "b", "c"]), recorded, vec![quality()]);
    set.summary_scorers = Some(vec![accuracy]);

    let report = block_on(run_golden_set(&set)).expect("the set runs");

    let summaries = report.summaries.clone().expect("summaries");
    assert_eq!(
        summaries,
        BTreeMap::from([("accuracy".to_owned(), ScoreResult::scored(2.0 / 3.0))])
    );
    assert!(
        format_report(&report).contains(
            "## Summaries\n\n| Summary | Score |\n| --- | ---: |\n| accuracy | 0.667 |\n"
        )
    );
    let mut minimums = BTreeMap::new();
    minimums.insert("accuracy".to_owned(), 0.9);
    assert_eq!(
        check_thresholds(&report, &minimums).expect("known names"),
        [ThresholdCheck {
            scorer: "accuracy".to_owned(),
            minimum: 0.9,
            mean: Some(2.0 / 3.0),
            passed: false,
            reason: None,
        }]
    );
    let runs = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&runs);
    let named = define_summary_scorer("quality", |_| ready(Ok(ScoreResult::scored(1.0))).boxed())
        .expect("a named summary scorer");
    let mut set = GoldenSet::new(
        cases_of(&["a", "b", "c"]),
        move |case: &EvalCase, trial: u64| {
            counter.fetch_add(1, Ordering::SeqCst);
            recorded(case, trial)
        },
        vec![quality()],
    );
    set.summary_scorers = Some(vec![named]);
    let error = block_on(run_golden_set(&set)).expect_err("a shared name rejects");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert_eq!(runs.load(Ordering::SeqCst), 0);
}
