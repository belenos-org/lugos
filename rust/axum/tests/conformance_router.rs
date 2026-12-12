// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG12: the reference's exchanges, replayed through an axum application (ADR 0029, section 7).
//! `conformance/fixtures/ag-ui/router.json` holds those of its plugin: the agents `writer` and
//! `rival` (`publish` and `archive`, which need approval, and `ask`), a memory desk at 2200-01-01,
//! the `x-actor` header as the actor, the editor alone allowed to answer and each run given the next
//! scripted model. Frames and JSON are compared as canonical JSON (divergence D-9).

mod support;

use axum::Router;
use lugos_axum::lugos_router;
use lugos_core::{FinishReason, ModelStreamPart, ReportedUsage, ToolCall, UnifiedFinishReason};
use lugos_hitl::memory_approval_store;
use lugos_testing::{canonical, fake_model};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use support::{
    Log, Queue, Tasks, Turn, Value, approvals, fixture_agent, frames, json, options, read, request,
    send, text,
};

/// A prefix that itself holds `/agents/`.
const PREFIX: &str = "/v1/agents/team";

/// A part of a model reply, as the fixture writes it.
fn part_of(part: &Value) -> ModelStreamPart {
    match &*text(&part["type"]) {
        "text-delta" => ModelStreamPart::TextDelta { delta: text(&part["delta"]) },
        "tool-call" => ModelStreamPart::ToolCall(ToolCall {
            call_id: text(&part["callId"]),
            name: text(&part["name"]),
            input: text(&part["input"]),
        }),
        "finish" => {
            let count = |name: &str| part["usage"][name].as_u64();
            let usage = ReportedUsage {
                input_tokens: count("inputTokens"),
                output_tokens: count("outputTokens"),
                ..ReportedUsage::default()
            };
            let unified = match &*text(&part["finishReason"]["unified"]) {
                "stop" => UnifiedFinishReason::Stop,
                "tool-calls" => UnifiedFinishReason::ToolCalls,
                other => panic!("an unknown finish reason: {other}"),
            };
            let finish_reason = FinishReason { unified, raw: None };
            ModelStreamPart::Finish { finish_reason, usage: Some(usage) }
        }
        other => panic!("an unknown part: {other}"),
    }
}

fn turn_of(turn: &Value) -> Turn {
    turn.as_array().expect("a turn").iter().map(part_of).collect()
}

/// A body as it is compared: frames and JSON as canonical JSON, text as is.
fn comparable(content_type: Option<&str>, body: &str) -> Vec<String> {
    match content_type {
        Some("text/event-stream") => frames(body).iter().map(canonical).collect(),
        Some(json_type) if json_type.starts_with("application/json") => {
            vec![canonical(&json(body))]
        }
        _ => vec![body.to_owned()],
    }
}

/// FR-PLG12: given the router exchanges recorded from the reference's plugin, when they are
/// replayed in order through an axum application that nests the router under a prefix, then each
/// status, content type and body equals the recorded one, frames and JSON compared as canonical
/// JSON
#[test]
fn every_recorded_exchange_gets_the_reference_s_answer() {
    let fixture = json(&read("conformance/fixtures/ag-ui/router.json"));
    let exchanges = fixture["exchanges"].as_array().expect("exchanges");
    assert_eq!(exchanges.len(), 15);
    let (tasks, queue, log) = (Tasks::default(), Queue::default(), Log::default());
    let consents = Arc::new(AtomicBool::new(true));
    let mut options = options(&tasks, &queue);
    for name in ["writer", "rival"] {
        options.agents.insert(name.to_owned(), Arc::new(fixture_agent(name, &log)));
    }
    options.approvals = Some(approvals(&Arc::new(memory_approval_store()), &consents));
    let app = Router::new().nest(PREFIX, lugos_router(options).expect("a router"));

    for exchange in exchanges {
        if let Some(script) = exchange["script"].as_array() {
            let model = fake_model(script.iter().map(turn_of).collect());
            queue.lock().expect("unpoisoned").push_back(Arc::new(model));
        }
        consents.store(exchange["policy"] != "canAnswer returns 1", Ordering::SeqCst);
        let sent = &exchange["request"];
        let headers: Vec<(String, String)> = sent["headers"]
            .as_array()
            .expect("headers")
            .iter()
            .map(|pair| (text(&pair[0]), text(&pair[1])))
            .collect();
        let headers: Vec<(&str, &str)> =
            headers.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
        let path = format!("{PREFIX}{}", text(&sent["path"]));
        let sent = request(&text(&sent["method"]), &path, &headers, &text(&sent["body"]));

        let got = send(&tasks, &app, sent);

        let (name, expected) = (&exchange["name"], &exchange["response"]);
        let content_type = text(&expected["contentType"]);
        let expected = (
            expected["status"].as_u64(),
            Some(content_type.as_str()),
            comparable(Some(&content_type), &text(&expected["body"])),
        );
        let got_type = got.content_type.as_deref();
        let got = (Some(got.status.into()), got_type, comparable(got_type, &got.text));
        assert_eq!(got, expected, "{name}");
    }
}
