// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/read-tool-results.test.ts
//!
//! Task: read what the model receives from a server's tools: the structured content when there
//! is one, else the content array; an error result or a server failure as a `tool_failed` value,
//! and arguments that are not an object as `input_invalid`, never sent.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, RunOptions, StopReason, ToolResult, ToolResultKind};
use lugos_mcp::{McpConnection, McpOptions, connect_mcp};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{McpServer, Retry, call_turn, events, scripted_agent, text_result, text_turn, tool};

/// What a run whose model calls `calls` at once reports: its tool results and its stop reason.
fn run(
    connection: &McpConnection,
    calls: &[(&str, Value)],
) -> (Vec<ToolResult>, Option<StopReason>) {
    let script = vec![call_turn(calls), text_turn("Done.")];
    let (agent, _) = scripted_agent(&connection.tools, script, "rs-", "shopper", 2);
    let (mut results, mut stop) = (Vec::new(), None);
    for event in events(agent.run("Go.", RunOptions::default()).expect("a run")) {
        match event {
            AgentEvent::ToolResult { result } => results.push(result),
            AgentEvent::RunFinished { stop_reason, .. } => stop = Some(stop_reason),
            _ => {}
        }
    }
    connection.close();
    (results, stop)
}

fn connect(url: &str, server: &Arc<McpServer>) -> McpConnection {
    block_on(connect_mcp(McpOptions::new(url, server.clone()))).expect("connected")
}

fn image() -> Value {
    json!({ "type": "image", "data": "", "mimeType": "image/png" })
}

/// FR-MCP4: given tools returning structuredContent, only content, isError: true, and one whose server handler throws, when a run calls them, then the model receives the structured content, the content array, a tool_failed error with the isError text, and a tool_failed error with the handler’s error message, and the run ends end
#[test]
fn fr_mcp4_what_the_model_receives() {
    let answer = |name: &str, _: &Map<String, Value>, _: &Retry| {
        Some(match name {
            "structured" => Ok(json!({
                "content": [{ "type": "text", "text": "{\"total\":3}" }],
                "structuredContent": { "total": 3 },
            })),
            "plain" => Ok(text_result("three items")),
            "failing" => {
                let mut result = text_result("quota exceeded");
                result["isError"] = json!(true);
                Ok(result)
            }
            // A handler that fails answers with a JSON-RPC error: a protocol error for the client.
            _ => Err("the handler broke".to_owned()),
        })
    };
    let names = ["structured", "plain", "failing", "throwing"];
    let listed = names.iter().map(|name| tool(name, None, json!({}))).collect();
    let server = Arc::new(McpServer::new("shop", listed).answering(answer));
    let connection = connect("http://shop.test/mcp", &server);
    let calls: Vec<(&str, Value)> = names.iter().map(|name| (*name, json!({}))).collect();
    let (results, stop) = run(&connection, &calls);

    assert_eq!(stop, Some(StopReason::End));
    assert_eq!(server.calls("tools/call").len(), 4);
    let kinds: Vec<(&str, ToolResultKind)> =
        results.iter().map(|result| (result.name.as_str(), result.kind)).collect();
    assert_eq!(
        kinds,
        [
            ("structured", ToolResultKind::Value),
            ("plain", ToolResultKind::Value),
            ("failing", ToolResultKind::Error),
            ("throwing", ToolResultKind::Error),
        ]
    );
    let outputs: Vec<&Value> = results.iter().map(|result| &result.output).collect();
    assert_eq!(
        outputs[..3],
        [
            &json!({ "total": 3 }),
            &json!([{ "type": "text", "text": "three items" }]),
            &json!({ "code": "tool_failed", "message": "quota exceeded" }),
        ]
    );
    assert_eq!(outputs[3]["code"], "tool_failed");
    assert!(
        outputs[3]["message"].as_str().is_some_and(|message| message.contains("the handler broke"))
    );
}

/// given a model that calls a tool with arguments that are not a JSON object, when the run executes it, then the model receives an input_invalid error and nothing is sent to the server; an object reaches the handler of a tool registered with an input schema as its arguments
#[test]
fn arguments_that_are_not_an_object() {
    let schema = json!({ "type": "object", "properties": { "text": { "type": "string" } } });
    // A tool with an input schema: the model's input reaches the handler as its arguments.
    let echo = |_: &str, arguments: &Map<String, Value>, _: &Retry| {
        Some(Ok(text_result(arguments.get("text").and_then(Value::as_str).unwrap_or("echoed"))))
    };
    let listed = vec![tool("echo", Some("Echoes."), json!({ "inputSchema": schema }))];
    let server = Arc::new(McpServer::new("echo", listed).answering(echo));
    let connection = connect("http://echo.test/mcp", &server);
    let calls = [
        ("echo", json!([1])),
        ("echo", json!("text")),
        ("echo", Value::Null),
        ("echo", json!({ "text": "ping" })),
    ];
    let (results, _) = run(&connection, &calls);

    let refused = json!({ "code": "input_invalid", "message": "the arguments must be an object" });
    let outputs: Vec<Value> = results.into_iter().map(|result| result.output).collect();
    assert_eq!(
        outputs,
        [refused.clone(), refused.clone(), refused, json!([{ "type": "text", "text": "ping" }])]
    );
    assert_eq!(server.calls("tools/call").len(), 1);
    // The model saw the schema the server declared.
    assert_eq!(Value::Object(connection.tools[0].spec().input_schema), schema);
}

/// given isError results with several text parts and with an image only, when a run calls them, then the model receives tool_failed errors whose message is the text parts on separate lines, or a fixed message when there is no text
#[test]
fn error_texts() {
    let render = |name: &str, _: &Map<String, Value>, _: &Retry| {
        Some(Ok(match name {
            "texts" => json!({
                "content": [{ "type": "text", "text": "first" }, image(), { "type": "text", "text": "second" }],
                "isError": true,
            }),
            _ => json!({ "content": [image()], "isError": true }),
        }))
    };
    let listed = vec![
        tool("texts", Some("Fails with two texts."), json!({})),
        tool("image", Some("Fails with an image."), json!({})),
    ];
    let server = Arc::new(McpServer::new("render", listed).answering(render));
    let connection = connect("http://render.test/mcp", &server);
    let (results, _) = run(&connection, &[("texts", json!({})), ("image", json!({}))]);

    let outputs: Vec<(ToolResultKind, Value)> =
        results.into_iter().map(|result| (result.kind, result.output)).collect();
    assert_eq!(
        outputs,
        [
            (ToolResultKind::Error, json!({ "code": "tool_failed", "message": "first\nsecond" })),
            (
                ToolResultKind::Error,
                json!({ "code": "tool_failed", "message": "the MCP tool reported an error" })
            ),
        ]
    );
}
