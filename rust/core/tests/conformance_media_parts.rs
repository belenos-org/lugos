// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The part rules against the reference's verdicts (ADR 0026 §3): every case of
//! `conformance/fixtures/media/parts.json`, as run input and as tool content, gives the
//! reference's verdict and message. A case the Rust types cannot hold (a part of type `audio`, a
//! text, `data` or `url` that is not a string) is refused when its JSON is read, before any run
//! (divergence D-2); the reference refuses each of them too.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, Budget, ErrorCode, FilePart, ImagePart, StopReason, ToolResultKind, UserPart,
    define_agent, tool_content,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, settings, text, tool, tool_turn};

/// The cases of `parts.json`.
fn cases() -> Vec<Value> {
    let path =
        format!("{}/../../conformance/fixtures/media/parts.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the parts fixture is readable");
    let fixture: Value = serde_json::from_str(&text).expect("the parts fixture is JSON");
    fixture["cases"].as_array().expect("cases is an array").clone()
}

/// A string field of a part as the Rust types hold it: absent is `None`, a string is itself, and
/// any other value cannot be held (`Err`).
fn field(part: &Value, key: &str) -> Result<Option<String>, ()> {
    match part.get(key) {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(()),
    }
}

/// The part as a caller builds it in Rust, or `None` when the Rust types cannot hold it.
fn part_of(part: &Value) -> Option<UserPart> {
    let media_type = field(part, "mediaType").ok()??;
    let (data, url) = (field(part, "data").ok()?, field(part, "url").ok()?);
    match part["type"].as_str()? {
        "image" => Some(UserPart::Image(ImagePart { media_type, data, url })),
        "file" => {
            let filename = field(part, "filename").ok()?;
            Some(UserPart::File(FilePart { media_type, filename, data, url }))
        }
        _ => None,
    }
}

/// The parts of a case, or `None` when one of them cannot be held.
fn parts_of(case: &Value) -> Option<Vec<UserPart>> {
    let parts = case["parts"].as_array().expect("parts is an array");
    parts
        .iter()
        .map(|part| match part["type"].as_str() {
            Some("text") => part["text"].as_str().map(|text| UserPart::Text { text: text.into() }),
            _ => part_of(part),
        })
        .collect()
}

/// The verdict on `parts` as run input: accepted once the run ends after one model call, or the
/// error `run` returns, with no event and no model call.
fn as_input(parts: Vec<UserPart>) -> Value {
    let model = Arc::new(ScriptedModel::new(vec![text(&["ok"])]));
    let agent = define_agent(model.clone(), Budget::new(1), settings::<()>("a")).expect("agent");
    match agent.run(parts, Default::default()) {
        Err(error) => {
            assert_eq!(model.sent().len(), 0, "a refused input makes no model call");
            assert_eq!(error.code, ErrorCode::ConfigInvalid);
            json!({ "error": { "name": error.name(), "code": "config_invalid", "message": error.message } })
        }
        Ok(handle) => {
            let events: Vec<AgentEvent> = block_on(handle.collect());
            assert_eq!(model.sent().len(), 1, "an accepted input makes its model call");
            match events.last() {
                Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. }) => {
                    json!({ "accepted": true })
                }
                other => panic!("the accepted input did not run to its end: {other:?}"),
            }
        }
    }
}

/// The verdict on `parts` as the tool content a tool returns: accepted for a `content` result,
/// else the tool error of its `error` result.
fn as_tool_content(parts: Vec<UserPart>) -> Value {
    let turns = vec![tool_turn(&[("c1", "snap", "{}")]), text(&["ok"])];
    let model = Arc::new(ScriptedModel::new(turns));
    let snap = tool("snap", move |_, _| {
        futures::future::ready(Ok(tool_content(parts.clone(), json!({ "ok": true })))).boxed()
    });
    let mut options = settings::<()>("a");
    options.tools = vec![snap.arc()];
    let agent = define_agent(model, Budget::new(2), options).expect("agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run("Snap it.", Default::default()).expect("a run").collect());
    let result = events
        .iter()
        .find_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .expect("a tool result");
    match result.kind {
        ToolResultKind::Content => json!({ "accepted": true }),
        ToolResultKind::Error => json!({ "error": result.output }),
        other => panic!("tool content gave a {other:?} result"),
    }
}

/// FR-PMD3: given every case of media/parts.json as run input and as tool content, when the Rust
/// port runs it, then each verdict equals the reference's: accepted, or LugosConfigError with the
/// reference's message naming the index and rule (tool content: tool_failed with the reference's
/// text), and a refused input emits no event and makes no model call
#[test]
fn every_parts_case_gives_the_reference_verdict() {
    let mut unheld = Vec::new();
    for case in cases() {
        let name = case["name"].as_str().expect("a name");
        let Some(parts) = parts_of(&case) else {
            // The Rust types cannot hold it: its JSON is refused when read, as the reference
            // refuses the part when it runs.
            let read = serde_json::from_value::<Vec<UserPart>>(case["parts"].clone());
            assert!(read.is_err(), "{name}: the unheld parts read");
            assert!(case["verdict"].get("error").is_some(), "{name}: the reference accepts it");
            unheld.push(name.to_owned());
            continue;
        };
        let verdict = match case["where"].as_str() {
            Some("run input") => as_input(parts),
            Some("tool content") => as_tool_content(parts),
            other => panic!("{name}: no place {other:?}"),
        };
        assert_eq!(verdict, case["verdict"], "{name}");
    }
    assert_eq!(
        unheld,
        [
            "a part of type audio",
            "a text part whose text is a number",
            "data that is not a string",
            "a url that is not a string",
        ]
    );
}
