// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/answer-channel.test.ts
//!
//! Tool-only answer mode and held text, served (ADR 0007): FR-TC7 and FR-HT3. Each test checks
//! the very body the client read, frame by frame.

mod support;

use futures::{FutureExt, future};
use lugos_core::{Agent, Budget, Decision, Middleware, StreamText};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use support::{agent_options, count, reply, scripted_with, serve_once, tool, types_of};

fn is_text(event: &&Value) -> bool {
    event["type"].as_str().is_some_and(|kind| kind.starts_with("TEXT_MESSAGE_"))
}

const ANSWER_SENTINEL: &str = "SENTINEL-answer-text-5c1e";
const ONLY_SENTINEL: &str = "SENTINEL-text-only-93fa";

/// FR-TC7: given an agent with endOn: 'answer', served: a run whose replies call search, then call
/// answer with text holding a sentinel alongside the call; a run whose model replies with text
/// only, holding a sentinel, when the client runs each, then no frame of either stream is a
/// TEXT_MESSAGE_* event and neither sentinel appears in any frame; the first stream ends with
/// RUN_FINISHED outcome success and result equal to the answer tool's value; the second ends with
/// RUN_ERROR code tool_call_missing; the client completes both
#[test]
fn fr_tc7_an_answer_tool_s_run_streams_no_text() {
    let answer = json!({ "title": "Final answer", "sources": ["doc-1"] });
    let agent = |script| {
        let search = tool("search", json!({ "hits": 1 }));
        let mut options = agent_options(vec![search, tool("answer", answer.clone())]);
        options.end_on = Some("answer".to_owned());
        scripted_with(script, Budget::new(5), options).0
    };
    let first = serve_once(agent(vec![
        reply(&[], &[("call-search", "search", r#"{"q":"x"}"#)]),
        reply(
            &["Here is ", ANSWER_SENTINEL, " the answer."],
            &[("call-answer", "answer", r#"{"title":"Final answer"}"#)],
        ),
    ]));
    let second = serve_once(agent(vec![reply(&["Just ", ONLY_SENTINEL, " text."], &[])]));
    for client in [&first, &second] {
        assert_eq!(client.events.iter().filter(is_text).count(), 0);
        assert!(!client.text.contains(ANSWER_SENTINEL) && !client.text.contains(ONLY_SENTINEL));
    }
    assert_eq!(count(&first.events, "TOOL_CALL_START"), 2);
    assert_eq!(first.last()["type"], "RUN_FINISHED");
    assert_eq!(first.last()["outcome"], json!({ "type": "success" }));
    assert_eq!(first.last()["result"], answer);
    assert_eq!(second.last()["type"], "RUN_ERROR");
    assert_eq!(second.last()["code"], "tool_call_missing");
}

const GUIDED_SENTINEL: &str = "SENTINEL-guided-reply-7d20";

/// The `Held` run of FR-HT1, with a sentinel in the guided reply's text.
fn held_run() -> Agent {
    let script = vec![
        reply(&["Guided ", GUIDED_SENTINEL, " text."], &[("call-1", "look", "{}")]),
        reply(&["Kept ", "reply ", "text."], &[("call-2", "look", "{}")]),
        reply(&["Done."], &[]),
    ];
    let guided = AtomicBool::new(false);
    let mut guide = Middleware::default();
    guide.after_model = Some(Arc::new(move |_, _| {
        let feedback = "Look again.".to_owned();
        let proceed = guided.swap(true, Ordering::SeqCst);
        let decision = if proceed { Decision::Proceed } else { Decision::Guide { feedback } };
        future::ready(Ok(decision)).boxed()
    }));
    let mut options = agent_options(vec![tool("look", json!({ "seen": true }))]);
    options.stream_text = Some(StreamText::Held);
    options.middleware = vec![guide];
    scripted_with(script, Budget::new(5), options).0
}

/// The events from the `STEP_STARTED` of `step` up to the next `STEP_STARTED`.
fn step_of(events: &[Value], step: usize) -> &[Value] {
    let starts = events.iter().enumerate().filter(|(_, event)| event["type"] == "STEP_STARTED");
    let starts: Vec<usize> = starts.map(|(at, _)| at).collect();
    &events[starts[step - 1]..starts.get(step).copied().unwrap_or(events.len())]
}

/// FR-HT3: given the 'held' run of FR-HT1, with a sentinel in the guided reply's text, served, when
/// the client runs it, then the guided reply opens no TEXT_MESSAGE_START and no CUSTOM
/// lugos.discarded is sent; the sentinel appears in no frame; the second reply's text comes as one
/// TEXT_MESSAGE_START, one TEXT_MESSAGE_CONTENT and one TEXT_MESSAGE_END, before its
/// TOOL_CALL_START; the client completes the stream
#[test]
fn fr_ht3_held_text_is_streamed_once_kept() {
    let client = serve_once(held_run());
    let guided = step_of(&client.events, 1);
    assert!(types_of(guided).contains(&"CUSTOM"));
    assert_eq!(guided.iter().filter(is_text).count(), 0);
    assert!(client.events.iter().all(|event| event["name"] != "lugos.discarded"));
    assert!(!client.text.contains(GUIDED_SENTINEL));

    let second = step_of(&client.events, 2);
    let kept: Vec<&Value> = second.iter().filter(is_text).collect();
    let types: Vec<&Value> = kept.iter().map(|event| &event["type"]).collect();
    assert_eq!(types, ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END"]);
    assert_eq!(kept[1]["delta"], "Kept reply text.");
    let call = second
        .iter()
        .position(|event| event["type"] == "TOOL_CALL_START" && event["toolCallId"] == "call-2");
    let end = second.iter().position(|event| event["type"] == "TEXT_MESSAGE_END");
    assert!(end.is_some() && call > end);
    assert_eq!(client.last()["result"], "Done.");
}
