// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/bring-your-own-json-schema.test.ts
//!
//! Task: define a tool from a JSON Schema you already have, with a check written by hand. A Rust
//! `ToolInputSchema` always holds its JSON Schema, so a check alone does not compile (the
//! reference's FR-TL5 case here is a `ts-only` gap of the parity map).

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, ToolOutput,
    ToolResultKind, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
struct Loan {
    isbn: String,
}

/// given a tool defined from { schema, validate }, when the model calls it with valid then invalid
/// input, then the model sees the schema unchanged, execute receives the validated input, and the
/// invalid tool call is input_invalid
#[test]
fn a_hand_written_schema_and_check() {
    // The JSON Schema the model sees, given as is, next to the check of the input.
    let schema = json!({ "type": "object", "properties": { "isbn": { "type": "string" } }, "required": ["isbn"] });
    let loan_input =
        ToolInputSchema::new(schema.as_object().cloned().expect("an object"), |value| match value
            .get("isbn")
        {
            Some(Value::String(isbn)) => Ok(json!({ "isbn": isbn })),
            _ => Err(vec!["isbn must be a string".to_owned()]),
        });
    let lent = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&lent);
    let lend = define_tool(ToolDefinition::new(
        "lend_book",
        "Lend a book.",
        loan_input,
        Effect::Write,
        move |loan: Loan, _ctx: lugos_core::ToolContext| {
            record.lock().expect("unpoisoned").push(loan.isbn);
            futures::future::ready(Ok(ToolOutput::Value(json!("lent")))).boxed()
        },
    ))
    .expect("a valid tool");
    let call = |call_id: &str, input: &str| -> Vec<ModelStreamPart> {
        serde_json::from_value(json!([
            { "type": "tool-call", "callId": call_id, "name": "lend_book", "input": input },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ]))
        .expect("stream parts")
    };
    let stop = serde_json::from_value(
        json!([{ "type": "finish", "finishReason": { "unified": "stop" } }]),
    )
    .expect("stream parts");
    let model = Arc::new(fake_model(vec![
        call("call-1", "{\"isbn\":\"978-2-07-036822-8\"}"),
        call("call-2", "{\"isbn\":42}"),
        stop,
    ]));
    let mut options = AgentOptions::default();
    options.name = "desk".to_owned();
    options.tools = vec![lend];
    let agent = define_agent(model.clone(), Budget::new(4), options).expect("a valid agent");

    let run = agent.run("Lend two books.", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(run.collect());
    let results: Vec<(ToolResultKind, Value)> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some((result.kind, result.output.clone())),
            _ => None,
        })
        .collect();

    assert_eq!(Value::Object(model.requests()[0].tools[0].input_schema.clone()), schema);
    assert_eq!(*lent.lock().expect("unpoisoned"), ["978-2-07-036822-8"]);
    assert_eq!(results[0], (ToolResultKind::Value, json!("lent")));
    assert_eq!(
        (results[1].0, &results[1].1["code"]),
        (ToolResultKind::Error, &json!("input_invalid"))
    );
}
