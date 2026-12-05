// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/unit/fold.test.ts
//!
//! FR-OT6 (ADR 0010, section 5): the span fold, which is not public, observed through the traced
//! agent over a hand-written agent that replays each event sequence: every span operation reaches
//! the recording tracer. Its signature (`&TraceState` in, a new state and the operations out)
//! makes the fold pure; the test checks that the same sequence gives the same spans.

mod support;

use lugos_core::{Conversation, RunOptions};
use lugos_otel::{Content, TraceOptions, traced_agent};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{MemoryConversations, RecordingTracer, Replayed, collect, event};

const CONTENT_KEYS: [&str; 5] = [
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.system_instructions",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
];

fn started() -> Value {
    json!({ "type": "run.started", "runId": "run-1", "agent": "reader", "model": "p:m" })
}

fn step(n: u64) -> Value {
    json!({ "type": "step.started", "step": n })
}

fn delta() -> Value {
    json!({ "type": "text.delta", "messageId": "m1", "delta": "secret text" })
}

fn usage(estimated: bool) -> Value {
    let mut usage = json!({ "inputTokens": 10, "outputTokens": 5 });
    if estimated {
        usage["estimated"] = json!(true);
    }
    json!({ "type": "usage", "usage": usage })
}

fn call(id: &str) -> Value {
    json!({ "type": "tool.call", "call": { "callId": id, "name": "lookup", "input": "{\"q\":\"secret\"}" } })
}

fn result(id: &str, kind: &str) -> Value {
    let output = if kind == "value" {
        json!({ "found": "secret" })
    } else {
        json!({ "code": "tool_failed", "message": "secret" })
    };
    json!({ "type": "tool.result", "result": { "callId": id, "name": "lookup", "kind": kind, "output": output } })
}

fn finished(stop: &str) -> Value {
    let mut event = json!({ "type": "run.finished", "stopReason": stop });
    if stop == "end" {
        event["output"] = json!("secret output");
    }
    event
}

fn interrupt() -> Value {
    json!({
        "type": "interrupt",
        "request": {
            "requestId": "req-1",
            "reason": "approval",
            "call": { "callId": "c1", "name": "lookup", "input": "{}" },
        },
        "state": {
            "version": 1, "runId": "run-1", "agent": "reader", "messages": [], "step": 1,
            "usage": { "inputTokens": 0, "outputTokens": 0 },
            "pendingToolCalls": [], "toolResults": [], "approvals": [],
        },
    })
}

fn sequences() -> Vec<(&'static str, Vec<Value>)> {
    let error = json!({ "type": "run.error", "error": { "name": "LugosError", "message": "secret", "code": "provider_error" } });
    let deny = json!({ "type": "decision", "hook": "afterModel", "decision": { "kind": "deny", "reason": "no" } });
    let object = json!({ "type": "object.delta", "messageId": "m2", "partial": {} });
    vec![
        (
            "end",
            vec![
                started(),
                step(1),
                delta(),
                usage(false),
                call("c1"),
                result("c1", "value"),
                step(2),
                delta(),
                usage(false),
                finished("end"),
            ],
        ),
        (
            "max_steps",
            vec![
                started(),
                step(1),
                usage(false),
                call("c1"),
                result("c1", "error"),
                finished("max_steps"),
            ],
        ),
        ("budget", vec![started(), step(1), delta(), usage(false), finished("budget")]),
        ("denied", vec![started(), step(1), usage(false), deny, finished("denied")]),
        ("aborted", vec![started(), step(1), delta(), usage(true), finished("aborted")]),
        (
            "interrupted",
            vec![
                started(),
                step(1),
                usage(false),
                call("c1"),
                interrupt(),
                finished("interrupted"),
            ],
        ),
        ("run.error", vec![started(), step(1), delta(), error]),
        (
            "parallel batch",
            vec![
                started(),
                step(1),
                usage(false),
                call("a"),
                call("b"),
                call("c"),
                result("b", "denied"),
                result("c", "error"),
                result("a", "value"),
                step(2),
                usage(false),
                finished("end"),
            ],
        ),
        (
            "resume",
            vec![started(), result("c1", "value"), step(2), object, usage(false), finished("end")],
        ),
        ("recovery", vec![started(), usage(true), step(1), delta(), usage(false), finished("end")]),
        (
            "replayed run.started without model",
            vec![
                json!({ "type": "run.started", "runId": "run-1", "agent": "reader" }),
                interrupt(),
                finished("interrupted"),
            ],
        ),
    ]
}

/// The spans of `events`, folded from a fresh state with time `1000 + index`, as JSON with how many
/// times each ended and whether it changed after its end.
fn fold(events: &[Value], content: Content) -> Vec<Value> {
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(fixed_clock(1000, 1)));
    options.content = content;
    let events = events.iter().cloned().map(event).collect();
    let agent = traced_agent(Replayed { name: "reader".to_owned(), events }, options);
    let mut run_options = RunOptions::new(());
    let store = Arc::new(MemoryConversations::default());
    run_options.conversation = Some(Conversation::new(store, Some("conv-1".to_owned())));
    collect(agent.run("secret input", run_options).expect("the run starts"));
    let spans = tracer.spans();
    spans
        .iter()
        .map(|span| {
            let mut json = span.json();
            json["ends"] = json!(span.ends);
            json["late"] = json!(span.late);
            json
        })
        .collect()
}

/// FR-OT6: given the fold spans of the domain and event sequences listed in the test, each
/// terminal outcome (end, max_steps, budget, denied, aborted, interrupted, run.error), a parallel
/// tool batch, a resume, a recovery whose usage comes before any step and a replayed run.started
/// without model, when it folds them, then every started span is ended exactly once, ops hold no
/// content unless content is 'span', and the fold is pure
#[test]
fn the_fold_ends_every_span_once_and_records_content_only_on_request() {
    for (label, events) in sequences() {
        for content in [Content::None, Content::Span] {
            let spans = fold(&events, content);
            assert!(!spans.is_empty(), "{label}");
            for span in &spans {
                assert_eq!((&span["ends"], &span["late"]), (&json!(1), &json!(false)), "{label}");
            }
            let text = serde_json::to_string(&spans).expect("JSON");
            if content == Content::None {
                for key in CONTENT_KEYS {
                    assert!(!text.contains(key), "{label}: {key}");
                }
                assert!(!text.contains("secret"), "{label}");
            }
            assert!(!text.contains("gen_ai.system_instructions"), "{label}");
            // Pure: the same input gives the same output.
            assert_eq!(fold(&events, content), spans, "{label}");
        }
    }
    let all = sequences();
    // The recovered usage before any step makes no chat span but counts in the totals.
    let recovery = fold(&all[9].1, Content::None);
    let names: Vec<&Value> = recovery.iter().map(|span| &span["name"]).collect();
    assert_eq!(names, [&json!("invoke_agent reader"), &json!("chat m")]);
    assert_eq!(recovery[0]["attributes"]["gen_ai.usage.input_tokens"], 20);
    assert_eq!(recovery[0]["attributes"]["gen_ai.usage.output_tokens"], 10);
    // The replayed run.started without a model gives neither the provider nor the model.
    let replayed = serde_json::to_string(&fold(&all[10].1, Content::None)).expect("JSON");
    assert!(!replayed.contains("gen_ai.provider.name"));
    assert!(!replayed.contains("gen_ai.request.model"));
}
