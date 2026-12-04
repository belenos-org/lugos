// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/ask.test.ts
//!
//! The `ask` tool against MCP's form schema (ADR 0007, section 4): FR-ASK3, through real agent
//! runs. FR-ASK4 is carried by `usage_ask_the_user_a_question.rs`.

mod support;

use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, StopReason,
    ToolErrorCode, ToolResultKind, define_agent,
};
use lugos_hitl::{AskToolOptions, ask_tool};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{collect, from_json, interrupts, stop_reason_of, text_turn};

/// A reply that calls the named tools with the given inputs, in order.
fn call_turn(calls: &[(&str, Value)]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<Value> = calls
        .iter()
        .enumerate()
        .map(|(index, (name, input))| {
            json!({ "type": "tool-call", "callId": format!("call-{name}-{}", index + 1), "name": name, "input": input.to_string() })
        })
        .collect();
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } }));
    from_json(Value::Array(parts))
}

fn form(properties: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": properties, "required": required })
}

/// One property of each MCP primitive and enum schema kind, as MCP 2026-07-28 spells them.
fn primitives() -> Vec<(&'static str, Value)> {
    vec![
        ("email", json!({ "type": "string", "format": "email" })),
        ("uri", json!({ "type": "string", "format": "uri" })),
        ("date", json!({ "type": "string", "format": "date" })),
        (
            "dateTime",
            json!({ "type": "string", "format": "date-time", "title": "When", "description": "A time." }),
        ),
        ("text", json!({ "type": "string", "minLength": 1, "maxLength": 40, "default": "Ana" })),
        ("number", json!({ "type": "number", "minimum": 0, "maximum": 10.5, "default": 1.5 })),
        ("integer", json!({ "type": "integer", "minimum": 1, "maximum": 5 })),
        ("boolean", json!({ "type": "boolean", "default": true })),
        ("untitledSingle", json!({ "type": "string", "enum": ["red", "green"], "default": "red" })),
        (
            "titledSingle",
            json!({ "type": "string", "oneOf": [{ "const": "r", "title": "Red" }, { "const": "g", "title": "Green" }] }),
        ),
        (
            "untitledMulti",
            json!({ "type": "array", "minItems": 1, "maxItems": 2, "items": { "type": "string", "enum": ["a", "b", "c"] }, "default": ["a"] }),
        ),
        (
            "titledMulti",
            json!({ "type": "array", "items": { "anyOf": [{ "const": "a", "title": "A" }] } }),
        ),
        ("legacy", json!({ "type": "string", "enum": ["x", "y"], "enumNames": ["Ex", "Why"] })),
    ]
}

fn asking_agent(
    turns: Vec<Vec<ModelStreamPart>>,
    prefix: &str,
) -> (lugos_core::Agent, Arc<lugos_testing::FakeModel>) {
    let model = Arc::new(fake_model(turns));
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = vec![ask_tool(AskToolOptions::default())];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    let agent = define_agent(model.clone(), Budget::new(6), options).expect("a valid agent");
    (agent, model)
}

/// FR-ASK3: given askTool() in an agent, scripted ask calls whose requestedSchema uses each MCP
/// primitive (string with each format, number, integer, boolean, untitled and titled single-select,
/// untitled and titled multi-select, legacy enumNames), and calls with a nested object property, an
/// array of objects, a $ref, an unknown keyword, a format outside MCP's list, mode: 'url', or an
/// extra input key such as content, when they run, then each valid call interrupts, with
/// elicitation { message, requestedSchema } equal to the input, and each invalid call gets an
/// input_invalid result, the run continues, and nothing interrupts
#[test]
fn the_ask_tool_takes_mcp_forms_only() {
    let valid: Vec<Value> = primitives()
        .into_iter()
        .map(|(key, schema)| {
            json!({ "message": format!("Give {key}."), "requestedSchema": form(json!({ key: schema }), &[key]) })
        })
        .collect();
    let calls: Vec<_> = valid.iter().map(|input| ("ask", input.clone())).collect();
    let (asking, _) = asking_agent(vec![call_turn(&calls), text_turn("Not asked.")], "a-");
    let asked = collect(asking.run("Ask me.", RunOptions::default()));
    assert_eq!(stop_reason_of(&asked), Some(StopReason::Interrupted));
    let elicitations: Vec<Value> = interrupts(&asked)
        .iter()
        .map(|event| match event {
            AgentEvent::Interrupt { request, .. } => {
                assert_eq!(request.effect, Some(Effect::Read));
                assert_eq!(request.call.as_ref().map(|call| call.name.as_str()), Some("ask"));
                serde_json::to_value(&request.elicitation).expect("JSON")
            }
            _ => Value::Null,
        })
        .collect();
    assert_eq!(elicitations, valid);

    let name = form(json!({ "name": { "type": "string" } }), &[]);
    let invalid = [
        json!({ "message": "Nested.", "requestedSchema": form(json!({ "address": { "type": "object", "properties": { "city": { "type": "string" } } } }), &[]) }),
        json!({ "message": "Objects.", "requestedSchema": form(json!({ "people": { "type": "array", "items": { "type": "object", "properties": { "n": { "type": "string" } } } } }), &[]) }),
        json!({ "message": "Ref.", "requestedSchema": form(json!({ "name": { "$ref": "#/$defs/name" } }), &[]) }),
        json!({ "message": "Pattern.", "requestedSchema": form(json!({ "name": { "type": "string", "pattern": "^a" } }), &[]) }),
        json!({ "message": "Format.", "requestedSchema": form(json!({ "ip": { "type": "string", "format": "ipv4" } }), &[]) }),
        json!({ "mode": "url", "message": "Url.", "requestedSchema": name }),
        json!({ "message": "Pre-filled.", "requestedSchema": name, "content": { "name": "Ana" } }),
    ];
    let calls: Vec<_> = invalid.iter().map(|input| ("ask", input.clone())).collect();
    let (refusing, model) =
        asking_agent(vec![call_turn(&calls), text_turn("I will not ask.")], "b-");
    let refused = collect(refusing.run("Ask me.", RunOptions::default()));
    assert!(interrupts(&refused).is_empty());
    assert_eq!(stop_reason_of(&refused), Some(StopReason::End));
    let results: Vec<_> = refused
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result, .. } => Some(result.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(results.len(), invalid.len());
    for result in results {
        assert_eq!(result.kind, ToolResultKind::Error);
        let code = serde_json::to_value(ToolErrorCode::InputInvalid).expect("JSON");
        assert_eq!(result.output["code"], code);
    }
    assert_eq!(model.requests().len(), 2);
}
