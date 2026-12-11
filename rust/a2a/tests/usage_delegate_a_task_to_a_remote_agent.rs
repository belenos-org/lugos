// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/delegate-a-task-to-a-remote-agent.test.ts
//!
//! Task: let the model delegate a task to a remote agent and read its reply. Each tool call sends
//! one blocking `SendMessage`; a completed task, or a direct message, becomes the tool's value,
//! which reaches the model in a `tool` part as untrusted content. The remote agent here is a
//! transport answering `HttpRequest`s in process.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{
    BoxError, HttpRequest, HttpResponse, HttpTransport, ModelRequest, RunResult, StopReason,
    ToolSpec,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    call_turn, header_of, respond_json, run, scripted_agent, text_turn, tool_results_in,
};

/// What the remote agent received with one `SendMessage`.
#[derive(Debug, Clone)]
struct Received {
    method: Value,
    version: Option<String>,
    tenant: Value,
    message: Value,
}

/// A remote agent that answers every `SendMessage` with `result`, and what it received.
struct RemoteAgent {
    result: Value,
    received: Mutex<Vec<Received>>,
}

impl RemoteAgent {
    fn answer(&self, request: &HttpRequest) -> HttpResponse {
        if request.method == "GET" {
            let card = json!({
                "name": "weather",
                "description": "Answers questions about the weather.",
                "supportedInterfaces": [{
                    "url": "http://weather.test/a2a",
                    "protocolBinding": "JSONRPC",
                    "protocolVersion": "1.0",
                    "tenant": "team-blue", // sent with every message
                }],
            });
            return respond_json(200, &card);
        }
        let envelope: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        self.received.lock().expect("unpoisoned").push(Received {
            method: envelope["method"].clone(),
            version: header_of(&request.headers, "a2a-version"),
            tenant: envelope["params"]["tenant"].clone(),
            message: envelope["params"]["message"].clone(),
        });
        respond_json(200, &json!({ "jsonrpc": "2.0", "id": envelope["id"], "result": self.result }))
    }
}

impl HttpTransport for RemoteAgent {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        future::ready(Ok(self.answer(&request))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// The tool's values, the run's result, what the remote agent received, what the model saw.
struct Delegated {
    outputs: Vec<Value>,
    result: RunResult,
    received: Vec<Received>,
    seen: Vec<ModelRequest>,
}

/// Runs the assistant over a remote agent answering `result`: the tool's value, and the run.
fn delegate(result: Value) -> Delegated {
    let remote = Arc::new(RemoteAgent { result, received: Mutex::default() });
    let options: A2aOptions = A2aOptions::new("http://weather.test", remote.clone());
    let connection = block_on(connect_a2a(options)).expect("connected");
    let tool = connection.tool;
    // An assistant whose model asks the tool about Lyon once, then answers.
    let script =
        vec![call_turn(&tool.spec().name, json!("Lyon today?")), text_turn("Sunny in Lyon.")];
    let scripted = scripted_agent(vec![tool], script);
    let ended = run(&scripted.agent, "What is the weather in Lyon?");
    let outputs = tool_results_in(&scripted.model, 1)
        .into_iter()
        .map(|result| {
            assert_eq!(result["kind"], "value", "the tool result is {}", result["kind"]);
            result["output"].clone()
        })
        .collect();
    let received = remote.received.lock().expect("unpoisoned").clone();
    Delegated { outputs, result: ended, received, seen: scripted.model.requests() }
}

/// given a remote agent that completes the task with text, data and file artifacts, when the model
/// calls its tool, named and described after the card with one message as input, then the model
/// gets the text joined by lines, the data values, the files by reference or size, and the task’s
/// ids
#[test]
fn completed_task() {
    let completed = json!({
        "task": {
            "id": "task-1",
            "contextId": "context-1",
            "status": { "state": "TASK_STATE_COMPLETED" },
            "artifacts": [
                { "artifactId": "summary", "parts": [{ "text": "Sunny." }, { "text": "Light wind." }] },
                { "artifactId": "measures", "parts": [{ "data": { "temperature": 21, "unit": "celsius" } }] },
                {
                    "artifactId": "charts",
                    "parts": [
                        { "url": "https://weather.test/lyon.png", "mediaType": "image/png" },
                        // A raw part reaches the model by its decoded size only, never bytes.
                        { "raw": "JVBERi0xLjQ=", "filename": "report.pdf", "mediaType": "application/pdf" },
                    ],
                },
            ],
        }
    });
    let delegated = delegate(completed);

    // The tool as the model sees it: named after the card, described by it, one message.
    let input_schema = json!({
        "type": "object",
        "properties": {
            "message": { "type": "string", "description": "The message to send to the remote agent" },
        },
        "required": ["message"],
        "additionalProperties": false,
    });
    assert_eq!(
        delegated.seen[0].tools,
        [ToolSpec {
            name: "weather".to_owned(),
            description: "Answers questions about the weather.".to_owned(),
            input_schema: input_schema.as_object().cloned().expect("an object"),
        }]
    );

    assert_eq!(
        delegated.outputs,
        [json!({
            "text": "Sunny.\nLight wind.",
            "data": [{ "temperature": 21, "unit": "celsius" }],
            "files": [
                { "url": "https://weather.test/lyon.png", "mediaType": "image/png" },
                { "filename": "report.pdf", "mediaType": "application/pdf", "bytes": 8 },
            ],
            "taskId": "task-1",
            "contextId": "context-1",
        })]
    );
    assert!(!Value::Array(delegated.outputs.clone()).to_string().contains("JVBERi0xLjQ="));
    assert_eq!(delegated.result.stop_reason, Some(StopReason::End));
    assert_eq!(delegated.result.output, Some(json!("Sunny in Lyon.")));

    // One blocking SendMessage, at A2A 1.0, for the card's tenant, with the model's text.
    let [sent] = delegated.received.as_slice() else {
        panic!("expected one SendMessage, got {:?}", delegated.received)
    };
    assert_eq!(
        (&sent.method, sent.version.as_deref(), &sent.tenant),
        (&json!("SendMessage"), Some("1.0"), &json!("team-blue"))
    );
    assert_eq!(sent.message["role"], "ROLE_USER");
    assert_eq!(sent.message["parts"], json!([{ "text": "Lyon today?" }]));
    // The messageId is the tool call's idempotency key followed by the round, 0 first.
    let message_id = sent.message["messageId"].as_str().unwrap_or_default();
    assert!(message_id.ends_with(":0"), "{message_id}");
    assert!(sent.message.get("taskId").is_none(), "{}", sent.message);
}

/// given a completed task without artifacts, or a direct message instead of a task, when the model
/// calls the tool, then the value is the status message’s parts, or the message’s parts without
/// task ids
#[test]
fn status_or_direct_message() {
    let status = delegate(json!({
        "task": {
            "id": "task-2",
            "contextId": "context-2",
            "status": {
                "state": "TASK_STATE_COMPLETED",
                "message": { "messageId": "m1", "role": "ROLE_AGENT", "parts": [{ "text": "Sunny in Lyon." }] },
            },
        }
    }));
    assert_eq!(
        status.outputs,
        [json!({ "text": "Sunny in Lyon.", "taskId": "task-2", "contextId": "context-2" })]
    );

    // An agent may answer with a message, no task: its parts are the value.
    let direct = delegate(json!({
        "message": {
            "messageId": "m2",
            "role": "ROLE_AGENT",
            "parts": [{ "text": "Sunny in Lyon." }, { "data": { "temperature": 21 } }],
        }
    }));
    assert_eq!(
        direct.outputs,
        [json!({ "text": "Sunny in Lyon.", "data": [{ "temperature": 21 }] })]
    );
}
