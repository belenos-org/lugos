// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/write-a-scorer-of-your-own.test.ts
//!
//! Task: add a rule of the application's own as a scorer, beside the scorers lugos ships: a
//! scorer's input and result, scoring one recorded run directly, and the mistakes `define_scorer`
//! refuses.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::ready;
use lugos_core::{AgentEvent, ErrorCode, LugosError, RunResult};
use lugos_evals::{
    EvalCase, GoldenSet, ScoreResult, Scorer, ScorerInput, define_scorer, run_golden_set,
};
use serde_json::{Value, json};
use support::{event, replayed};

// A recorded run: the events an agent emitted, as the application logged them.
fn recorded() -> Vec<AgentEvent> {
    vec![
        event(json!({ "type": "run.started", "runId": "run-1", "agent": "help-desk" })),
        event(json!({ "type": "usage", "usage": { "inputTokens": 120, "outputTokens": 40 } })),
        event(json!({ "type": "run.finished", "stopReason": "end",
            "output": "Refunds are paid within 14 days." })),
    ]
}

/// A ticket: a case with its own token limit in `fields`.
fn ticket(id: &str, max_output_tokens: u64) -> EvalCase {
    let mut case = EvalCase::new(id);
    case.fields.insert("maxOutputTokens".to_owned(), json!(max_output_tokens));
    case
}

/// Whether a text names a number of days, as the reference's `/\d+ days/` does.
fn names_days(text: &str) -> bool {
    text.match_indices(" days").any(|(at, _)| text[..at].ends_with(|c: char| c.is_ascii_digit()))
}

/// given a token limit stored on each case and an asynchronous judge of the caller's own, when
/// they are defined with defineScorer and score a recorded run, then each returns a score in
/// [0, 1] or a reason why the run is not scored
#[test]
fn scorers_of_your_own_return_a_score_or_a_reason() {
    // The case's own field is read from `fields`.
    let within_limit = define_scorer("withinLimit", |input| {
        let limit = input.case.fields["maxOutputTokens"].as_u64().unwrap_or_default();
        let within = input.result.usage.output_tokens <= limit;
        ready(Ok(ScoreResult::scored(if within { 1.0 } else { 0.0 }))).boxed()
    })
    .expect("a named scorer");
    // A judge model, a lookup or any other asynchronous rule: lugos only needs the future.
    let mentions_delay: Scorer = define_scorer("mentionsDelay", |input| {
        async move {
            Ok(match &input.result.output {
                Some(Value::String(text)) => {
                    ScoreResult::scored(if names_days(text) { 1.0 } else { 0.0 })
                }
                _ => ScoreResult::not_scored("the run gave no text answer"),
            })
        }
        .boxed()
    })
    .expect("a named scorer");

    assert_eq!(within_limit.name, "withinLimit");
    let score =
        |scorer: &Scorer, input: ScorerInput| block_on(scorer.score(&input)).expect("scored");
    assert_eq!(
        score(&within_limit, ScorerInput::new(ticket("t1", 50), recorded())),
        ScoreResult::scored(1.0)
    );
    assert_eq!(
        score(&within_limit, ScorerInput::new(ticket("t2", 10), recorded())),
        ScoreResult::scored(0.0)
    );
    assert_eq!(
        score(&mentions_delay, ScorerInput::new(EvalCase::new("t1"), recorded())),
        ScoreResult::scored(1.0)
    );
    let stopped = vec![event(json!({ "type": "run.finished", "stopReason": "max_steps" }))];
    let stopped = ScorerInput {
        case: EvalCase::new("t1"),
        events: vec![],
        result: RunResult::from_events(&stopped),
    };
    assert_eq!(
        score(&mentions_delay, stopped),
        ScoreResult::not_scored("the run gave no text answer")
    );
    // A failed run (`run.error`) is still scored: its result carries the error and no output.
    let failed = vec![
        event(json!({ "type": "run.started", "runId": "run-2", "agent": "help-desk" })),
        event(
            json!({ "type": "run.error", "error": { "name": "Error", "message": "model unreachable" } }),
        ),
    ];
    let failed = ScorerInput::new(EvalCase::new("t1"), failed);
    assert_eq!(
        json!(failed.result.error),
        json!({ "name": "Error", "message": "model unreachable" })
    );
    assert_eq!(
        score(&mentions_delay, failed),
        ScoreResult::not_scored("the run gave no text answer")
    );
}

/// given a scorer that returns a score outside [0, 1], when it scores a run, then it rejects with
/// LugosConfigError, and so does the golden set that uses it
#[test]
fn a_score_outside_0_1_is_a_config_error() {
    for score in [-0.1, 1.5, f64::NAN] {
        let broken =
            define_scorer("broken", move |_| ready(Ok(ScoreResult::scored(score))).boxed())
                .expect("a named scorer");
        let error = block_on(broken.score(&ScorerInput::new(EvalCase::new("q1"), recorded())))
            .expect_err("out of range");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
    }
    let percent = define_scorer("percent", |_| ready(Ok(ScoreResult::scored(80.0))).boxed())
        .expect("a named scorer");
    let set = GoldenSet::new(
        vec![EvalCase::new("q1")],
        |_: &EvalCase, _| replayed(recorded()),
        vec![percent],
    );
    let error: LugosError = block_on(run_golden_set(&set)).expect_err("the set rejects");
    assert_eq!(error.message, "scorer percent returned 80, outside [0, 1]");
}

/// given a scorer without a name, or one that returns a bare number, when it is defined or
/// scores, then the empty name throws LugosConfigError, the bare number does not compile, and
/// compiled anyway it rejects with LugosConfigError (lugos-6v5)
#[test]
fn a_scorer_without_a_name_is_refused() {
    let error = define_scorer("", |_| ready(Ok(ScoreResult::scored(1.0))).boxed())
        .expect_err("an empty name");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    // A score function returns a `ScoreResult`: a bare number does not compile, and there is no
    // way to compile it anyway (divergence D-10).
}
