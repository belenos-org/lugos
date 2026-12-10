// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/cases-from-runs.test.ts
//!
//! Cases from runs (ADR 0014, section 3): FR-EVL1 to FR-EVL5 through the crate's public API. Runs
//! come from real agents on scripted models, or from records shaped as the core writes them.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, ErrorCode, ModelStreamPart, RunHandle, RunOptions, RunRecord,
    Tool, define_agent,
};
use lugos_evals::{
    EvalCase, Expected, GoldenSet, RunCase, RunSource, ScoreResult, TrajectoryEntry,
    TrajectoryOptions, TrajectoryOrder, case_from_run, format_cases, read_cases, run_golden_set,
    trajectory_match,
};
use lugos_testing::{canonical, fake_model, fixed_clock, seeded_random, sequential_ids};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{Returning, collect, event, part};

fn finish(unified: &str) -> ModelStreamPart {
    part(json!({ "type": "finish", "finishReason": { "unified": unified },
        "usage": { "inputTokens": 10, "outputTokens": 5 } }))
}

fn tool_call(call_id: &str, name: &str, input: &str) -> ModelStreamPart {
    part(json!({ "type": "tool-call", "callId": call_id, "name": name, "input": input }))
}

/// One agent run whose model asks for `calls` in its first step, then answers `answer`.
fn scripted_run(calls: Vec<ModelStreamPart>, answer: &str, input: &str) -> Vec<AgentEvent> {
    collect(scripted_handle(calls, answer, input))
}

/// The run of [`scripted_run`], not yet polled.
fn scripted_handle(calls: Vec<ModelStreamPart>, answer: &str, input: &str) -> RunHandle {
    let mut first = calls;
    first.push(finish("tool-calls"));
    let second = vec![part(json!({ "type": "text-delta", "delta": answer })), finish("stop")];
    let tools: Vec<Arc<dyn Tool>> = ["search", "fetch", "lookup"]
        .iter()
        .map(|name| {
            Arc::new(Returning {
                name: (*name).to_owned(),
                description: format!("The {name} tool."),
                output: json!({ "ok": true }),
            }) as Arc<dyn Tool>
        })
        .collect();
    let mut options = AgentOptions::default();
    options.name = "help-desk".to_owned();
    options.instructions = Some("Answer from the knowledge base.".to_owned());
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("run")));
    let agent = define_agent(Arc::new(fake_model(vec![first, second])), Budget::new(3), options)
        .expect("a valid agent");
    agent.run(input, RunOptions::default()).expect("the run starts")
}

fn recorded_calls() -> Vec<ModelStreamPart> {
    vec![
        tool_call("c1", "search", r#"{"q":"refunds","limit":3}"#),
        tool_call("c2", "fetch", "doc-7"),
    ]
}

fn entry(name: &str, input: Value) -> TrajectoryEntry {
    TrajectoryEntry::Input { name: name.to_owned(), input }
}

fn expected(output: &str, trajectory: Vec<TrajectoryEntry>) -> Expected {
    Expected { output: Some(json!(output)), trajectory: Some(trajectory), ..Expected::default() }
}

/// FR-EVL1: given a run ended with end, when caseFromRun reads its input, id and events, then the
/// case holds the input, the expected output and the trajectory in call order, a non-JSON input
/// stays raw, and an empty input throws
#[test]
fn a_case_from_events_holds_input_output_and_trajectory() {
    let input = "When are refunds paid?";
    let events = scripted_run(recorded_calls(), "Within 14 days.", input);

    let recorded =
        case_from_run(RunSource::Events { id: "refunds", input: &input.into(), events: &events })
            .expect("a run ended with end");

    assert_eq!(
        recorded,
        RunCase {
            id: "refunds".to_owned(),
            input: input.into(),
            expected: expected(
                "Within 14 days.",
                vec![
                    entry("search", json!({ "q": "refunds", "limit": 3 })),
                    TrajectoryEntry::Raw { name: "fetch".to_owned(), raw: "doc-7".to_owned() },
                ],
            ),
        }
    );
    let empty =
        case_from_run(RunSource::Events { id: "refunds", input: &"".into(), events: &events });
    assert_eq!(empty.expect_err("an empty input").code, ErrorCode::ConfigInvalid);
}

/// An ended record as the core writes it for a conversation run with two stored exchanges.
fn conversation_record() -> Value {
    let user =
        |text: &str| json!({ "role": "user", "content": [{ "type": "text", "text": text }] });
    let assistant =
        |text: &str| json!({ "role": "assistant", "content": [{ "type": "text", "text": text }] });
    json!({
        "runId": "run-3",
        "status": "ended",
        "version": 2,
        "journal": [],
        "end": { "stopReason": "end", "output": "Yes, by bank transfer." },
        "state": {
            "version": 1,
            "runId": "run-3",
            "agent": "help-desk",
            "step": 2,
            "usage": { "inputTokens": 40, "outputTokens": 12 },
            "pendingToolCalls": [],
            "toolResults": [],
            "approvals": [],
            "conversation": { "id": "conv-1", "input": "Can it be a transfer?" },
            "messages": [
                { "role": "system", "content": "Answer from the knowledge base." },
                // The two stored exchanges, loaded before the run's own input.
                user("When are refunds paid?"),
                assistant("Within 14 days."),
                user("How are they paid?"),
                assistant("To the original card."),
                user("Can it be a transfer?"),
                { "role": "assistant", "content": [{ "type": "tool-call", "callId": "c1",
                    "name": "search", "input": "{\"q\":\"transfer\"}" }] },
                { "role": "tool", "content": [{ "type": "tool-result", "callId": "c1",
                    "name": "search", "kind": "value", "output": { "hits": 1 } }] },
                assistant("Yes, by bank transfer."),
            ],
        },
    })
}

fn record(value: Value) -> RunRecord {
    serde_json::from_value(value).expect("a run record")
}

/// FR-EVL2: given an ended durable record of a conversation run with two stored exchanges, when
/// caseFromRun reads it, then the input is the run own, the id defaults to the run id and the
/// system message is never copied
#[test]
fn a_case_from_a_record_takes_the_run_own_input() {
    let ended = record(conversation_record());

    let recorded = case_from_run(RunSource::Record { record: &ended, id: None }).expect("ended");

    assert_eq!(
        recorded,
        RunCase {
            id: "run-3".to_owned(),
            input: "Can it be a transfer?".into(),
            expected: expected(
                "Yes, by bank transfer.",
                vec![entry("search", json!({ "q": "transfer" }))]
            ),
        }
    );
    assert!(!serde_json::to_string(&recorded).expect("JSON").contains("knowledge base"));
    let named = case_from_run(RunSource::Record { record: &ended, id: Some("transfer") });
    assert_eq!(named.expect("ended").id, "transfer");
    // A record with no user text has no input: refused, like the events form (judge finding 6).
    let mut silent = conversation_record();
    let state = silent["state"].as_object_mut().expect("a state");
    state.remove("conversation");
    state["messages"] = json!([{ "role": "system", "content": "Answer from the knowledge base." }]);
    let refused = case_from_run(RunSource::Record { record: &record(silent), id: None });
    assert_eq!(refused.expect_err("no input").code, ErrorCode::ConfigInvalid);
}

/// FR-EVL3: given events ending in run.error, a record with end.error, a max_steps stop, no
/// run.finished, or a record still running or interrupted, when caseFromRun reads them, then it
/// throws LugosConfigError naming the stop reason or the error code
#[test]
fn a_run_not_ended_with_end_is_refused_by_name() {
    let input = "When are refunds paid?";
    let started = event(json!({ "type": "run.started", "runId": "r", "agent": "help-desk" }));
    let failed = vec![
        started.clone(),
        event(json!({ "type": "run.error",
            "error": { "name": "LugosError", "code": "model_failed", "message": "down" } })),
    ];
    let stopped =
        vec![started.clone(), event(json!({ "type": "run.finished", "stopReason": "max_steps" }))];
    let mut error_end = conversation_record();
    error_end["end"] =
        json!({ "error": { "name": "LugosError", "code": "store_failed", "message": "lost" } });
    let message = |source: RunSource<'_>| {
        let error = case_from_run(source).expect_err("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        error.message
    };

    assert!(
        message(RunSource::Events { id: "a", input: &input.into(), events: &failed })
            .contains("model_failed")
    );
    assert!(
        message(RunSource::Record { record: &record(error_end), id: None })
            .contains("store_failed")
    );
    assert!(
        message(RunSource::Events { id: "b", input: &input.into(), events: &stopped })
            .contains("max_steps")
    );
    let _ = message(RunSource::Events { id: "c", input: &input.into(), events: &[started] });
    for status in ["running", "interrupted"] {
        let mut unended = conversation_record();
        unended["status"] = json!(status);
        let _ = message(RunSource::Record { record: &record(unended), id: None });
    }
}

/// FR-EVL4: given generated cases, when formatCases writes them and readCases reads them back,
/// then they are deep-equal, and a line whose expected has a bad shape throws naming its line
#[test]
fn generated_cases_are_written_and_read_back_equal() {
    let bad = [
        r#"{"id":"a","expected":"Within 14 days."}"#,
        r#"{"id":"b","expected":{"trajectory":{"name":"search"}}}"#,
        r#"{"id":"c","expected":{"trajectory":[{"name":"search"}]}}"#,
        r#"{"id":"d","expected":{"trajectory":[{"name":"search","raw":"x","input":1}]}}"#,
    ];
    for line in bad {
        let error = read_cases(&format!("\n{line}")).expect_err("a bad expected");
        assert_eq!(error.message, "line 2: expected is not { output?, trajectory? }");
    }

    let mut random = seeded_random(11);
    let words = ["a", "é", "\"quoted\"", "line\nbreak", "", "x y"];
    fn json_of(random: &mut lugos_testing::SeededRandom, words: &[&str], depth: i64) -> Value {
        let kind = random.int(0, if depth > 0 { 5 } else { 3 });
        match kind {
            0 | 3 => json!(random.pick(words).copied().unwrap_or_default()),
            1 => json!(random.int(-5, 5) as f64 / 2.0),
            2 => {
                random.pick(&[json!(true), json!(false), Value::Null]).cloned().unwrap_or_default()
            }
            4 => {
                let length = random.int(0, 3);
                Value::Array((0..length).map(|_| json_of(random, words, depth - 1)).collect())
            }
            _ => {
                let length = random.int(0, 3);
                let mut fields = Map::new();
                for index in 0..length {
                    fields.insert(format!("k{index}"), json_of(random, words, depth - 1));
                }
                Value::Object(fields)
            }
        }
    }
    for _ in 0..50 {
        let count = random.int(0, 4);
        let mut cases = Vec::new();
        for index in 0..count {
            let trajectory_length = random.int(0, 3);
            let mut trajectory = Vec::new();
            for _ in 0..trajectory_length {
                let name = random.pick(&words).copied().unwrap_or_default().to_owned();
                trajectory.push(if random.next_float() < 0.3 {
                    let raw = random.pick(&words).copied().unwrap_or_default().to_owned();
                    TrajectoryEntry::Raw { name, raw }
                } else {
                    TrajectoryEntry::Input { name, input: json_of(&mut random, &words, 2) }
                });
            }
            let output = json_of(&mut random, &words, 2);
            let mut case = EvalCase::new(format!("case-{index}"));
            if random.next_float() < 0.5 {
                case.should_abstain = Some(random.next_float() < 0.5);
            } else {
                case.expected = Some(Expected {
                    output: Some(output),
                    trajectory: Some(trajectory),
                    ..Expected::default()
                });
            }
            cases.push(case);
        }

        // Deep equality as the reference means it: one number type, so the canonical forms
        // (a whole double reads back as an integer `Number`, the same ECMAScript value).
        let read = read_cases(&format_cases(&cases)).expect("the cases read");
        assert_eq!(read.len(), cases.len());
        assert_eq!(canonical(&json!(read)), canonical(&json!(cases)));
    }
}

/// FR-EVL5: given a case built from a recorded run, when it replays through runGoldenSet with a
/// model scripted for the same tool calls, then trajectoryMatch same scores 1, and changing one
/// tool name or one argument scores 0
#[test]
fn a_recorded_case_replays_and_catches_a_changed_tool_call() {
    let input = "When are refunds paid?";
    let events = scripted_run(recorded_calls(), "Within 14 days.", input);
    let recorded =
        case_from_run(RunSource::Events { id: "refunds", input: &input.into(), events: &events })
            .expect("an ended run");
    let replay = |calls: Vec<ModelStreamPart>| {
        let run = move |case: &EvalCase, _trial: u64| {
            let input = case.fields["input"].as_str().unwrap_or_default();
            Ok(scripted_handle(calls.clone(), "Within 14 days.", input).boxed())
        };
        let scorers = vec![trajectory_match(TrajectoryOptions::new(TrajectoryOrder::Same))];
        let set = GoldenSet::new(vec![EvalCase::from(recorded.clone())], run, scorers);
        block_on(run_golden_set(&set)).expect("the set runs").results[0].scores["trajectoryMatch"]
            .clone()
    };

    let same = replay(recorded_calls());
    let renamed = replay(vec![recorded_calls()[0].clone(), tool_call("c2", "lookup", "doc-7")]);
    let changed = replay(vec![
        tool_call("c1", "search", r#"{"q":"refunds","limit":4}"#),
        recorded_calls()[1].clone(),
    ]);

    assert_eq!(same, ScoreResult::scored(1.0));
    assert_eq!(renamed, ScoreResult::scored(0.0));
    assert_eq!(changed, ScoreResult::scored(0.0));
}
