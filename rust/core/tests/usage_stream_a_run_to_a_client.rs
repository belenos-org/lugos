// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/stream-a-run-to-a-client.test.ts
//!
//! Task: send a run's events to a client (a browser, a log, a queue) as JSON lines, and rebuild
//! the run's result on the other side with `RunResult::from_events`, the same fold the handle's
//! result uses. The default id generator is not exported in Rust: an agent without `ids` uses it,
//! which the last test checks through the run ids a client receives.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, AssistantPart, BoxError, Budget, Decision, IdGen, Message,
    Middleware, RandomIds, RunOptions, RunResult, StreamText, define_agent,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, text_turn};

fn agent(name: &str, turns: usize) -> lugos_core::Agent {
    let replies = (0..turns).map(|_| text_turn(&["Roses ", "are ", "red."], 10, 6)).collect();
    let mut options = AgentOptions::<()>::default();
    options.name = name.to_owned();
    define_agent(Arc::new(ScriptedModel::new(replies)), Budget::new(1), options).expect("valid")
}

/// given a run, when its events are sent as JSON lines, then the client rebuilds the same result
/// with resultFromEvents
#[test]
fn a_client_rebuilds_the_result_from_json_lines() {
    let mut run =
        agent("poet", 1).run("A short poem, please.", RunOptions::default()).expect("starts");

    // Server side: every event is plain JSON data.
    let lines: Vec<String> = block_on((&mut run).collect::<Vec<AgentEvent>>())
        .iter()
        .map(|event| serde_json::to_string(event).expect("an event has a JSON form"))
        .collect();
    // Client side: parse the lines back into events and fold them.
    let received: Vec<AgentEvent> =
        lines.iter().map(|line| serde_json::from_str(line).expect("an event")).collect();
    let rebuilt = RunResult::from_events(&received);

    assert_eq!(rebuilt, block_on(run.result()));
    assert_eq!(
        serde_json::to_value(&rebuilt).expect("JSON"),
        json!({ "output": "Roses are red.", "stopReason": "end", "usage": { "inputTokens": 10, "outputTokens": 6 } })
    );
    let deltas: Vec<&str> = received
        .iter()
        .filter_map(|event| match event {
            AgentEvent::TextDelta { delta, .. } => Some(delta.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(deltas, ["Roses ", "are ", "red."]);
}

/// given events of several model calls, an interrupt and a run.error, when they are folded, then
/// usage is summed, the interrupt state is kept and the error is the result’s error
#[test]
fn the_fold_sums_usage_and_keeps_the_state_and_the_error() {
    let state = json!({
        "version": 1,
        "runId": "run-1",
        "agent": "poet",
        "messages": [],
        "step": 1,
        "usage": { "inputTokens": 10, "outputTokens": 2 },
        "pendingToolCalls": [],
        "toolResults": [],
        "approvals": [{ "requestId": "req-1", "reason": "publish needs approval" }],
    });
    let events = |lines: serde_json::Value| -> Vec<AgentEvent> {
        serde_json::from_value(lines).expect("events")
    };
    let interrupted = RunResult::from_events(&events(json!([
        { "type": "run.started", "runId": "run-1", "agent": "poet" },
        { "type": "usage", "usage": { "inputTokens": 10, "outputTokens": 2 } },
        { "type": "usage", "usage": { "inputTokens": 20, "outputTokens": 3, "estimated": true } },
        {
            "type": "interrupt",
            "request": { "requestId": "req-1", "reason": "publish needs approval" },
            "state": state,
        },
        { "type": "run.finished", "stopReason": "interrupted" },
    ])));
    assert_eq!(
        serde_json::to_value(interrupted).expect("JSON"),
        json!({
            "usage": { "inputTokens": 30, "outputTokens": 5, "estimated": true },
            "stopReason": "interrupted",
            "state": state,
        })
    );

    let error = json!({ "name": "LugosError", "message": "reply cut", "code": "model_incomplete" });
    let failed = RunResult::from_events(&events(json!([
        { "type": "usage", "usage": { "inputTokens": 4, "outputTokens": 1 } },
        { "type": "run.error", "error": error },
    ])));
    assert_eq!(
        serde_json::to_value(failed).expect("JSON"),
        json!({ "usage": { "inputTokens": 4, "outputTokens": 1 }, "error": error })
    );
}

/// The event kinds of a run, with each text delta's text.
fn kinds(run: lugos_core::RunHandle) -> Vec<String> {
    block_on(run.collect::<Vec<AgentEvent>>())
        .iter()
        .map(|event| match event {
            AgentEvent::TextDelta { delta, .. } => format!("text:{delta}"),
            other => serde_json::to_value(other).expect("JSON")["type"]
                .as_str()
                .expect("a type")
                .to_owned(),
        })
        .collect()
}

/// given streamText: 'held' and a reply in three deltas, when it runs, then the client gets the
/// reply's text as one text.delta, after the model call is charged and after afterModel let it
/// through
#[test]
fn held_text_comes_as_one_delta_after_review() {
    let reviewed = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&reviewed);
    let mut review = Middleware::default();
    review.after_model = Some(Arc::new(
        move |_, message: Message| -> BoxFuture<'static, Result<Decision, BoxError>> {
            let text: String = match message {
                Message::Assistant { content } => content
                    .iter()
                    .map(|part| match part {
                        AssistantPart::Text { text } => text.as_str(),
                        _ => "",
                    })
                    .collect(),
                _ => String::new(),
            };
            seen.lock().expect("unpoisoned").push(text);
            future::ready(Ok(Decision::Proceed)).boxed()
        },
    ));
    let mut options = AgentOptions::<()>::default();
    options.name = "careful".to_owned();
    options.middleware = vec![review];
    options.stream_text = Some(StreamText::Held);
    let model = Arc::new(ScriptedModel::new(vec![text_turn(&["Roses ", "are ", "red."], 10, 6)]));
    let held = define_agent(model, Budget::new(1), options).expect("a valid agent");
    let live = agent("eager", 1);

    assert_eq!(
        kinds(held.run("A poem.", RunOptions::default()).expect("starts")),
        ["run.started", "step.started", "usage", "text:Roses are red.", "run.finished"]
    );
    assert_eq!(*reviewed.lock().expect("unpoisoned"), ["Roses are red."]);
    assert_eq!(
        kinds(live.run("A poem.", RunOptions::default()).expect("starts")),
        [
            "run.started",
            "step.started",
            "text:Roses ",
            "text:are ",
            "text:red.",
            "usage",
            "run.finished"
        ]
    );
}

/// Whether `id` is a version-4 UUID in lower-case hexadecimal.
fn is_uuid_v4(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    let lengths: Vec<usize> = groups.iter().map(|group| group.len()).collect();
    lengths == [8, 4, 4, 4, 12]
        && groups.iter().all(|group| group.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')))
        && groups[2].starts_with('4')
        && groups[3].starts_with(['8', '9', 'a', 'b'])
}

/// given an agent without ids, when it runs, then each run.started a client receives carries a run
/// id from randomIds: a random UUID
#[test]
fn run_ids_are_random_uuids_by_default() {
    // The default id generator, `RandomIds`, draws a version-4 UUID at each call.
    let ids = RandomIds::default();
    assert!(is_uuid_v4(&ids.next_id()));
    assert_ne!(ids.next_id(), ids.next_id());

    let greeter = agent("greeter", 2);
    let mut run_ids = Vec::new();
    for input in ["Hi", "Hi again"] {
        for event in
            block_on(greeter.run(input, RunOptions::default()).expect("starts").collect::<Vec<_>>())
        {
            if let AgentEvent::RunStarted { run_id, .. } = event {
                run_ids.push(run_id);
            }
        }
    }
    assert!(is_uuid_v4(&run_ids[0]), "{}", run_ids[0]);
    assert!(is_uuid_v4(&run_ids[1]), "{}", run_ids[1]);
    assert_ne!(run_ids[0], run_ids[1]);
}
