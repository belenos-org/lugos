// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/handle-a-failed-remote-task.test.ts
//!
//! Task: let the model see why a remote agent could not do its task, and go on. Guide:
//! docs/guides/a2a.md, "Failure cases". Once connected, every remote failure is a `tool_failed`
//! value the model receives, naming the task's state with the agent's status text; an input
//! without a string `message` is `input_invalid` and sends nothing. Nothing panics, and the run
//! continues to its next step.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport, ModelStreamPart, StopReason};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{
    code_of, parts, respond, respond_json, run, scripted_agent, text_turn, tool_results_in,
};

/// The remote agent's card.
fn card() -> Value {
    json!({
        "name": "hotels",
        "supportedInterfaces": [
            { "url": "http://hotels.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
        ],
    })
}

/// What the remote agent answers to the `SendMessage` of JSON-RPC id `id`.
type Answer = Arc<dyn Fn(Value) -> HttpResponse + Send + Sync>;

/// A remote agent whose every `SendMessage` gets `answer`; how many it received.
struct RemoteAgent {
    answer: Answer,
    messages: AtomicUsize,
}

impl HttpTransport for RemoteAgent {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        if request.method == "GET" {
            return future::ready(Ok(respond_json(200, &card()))).boxed();
        }
        self.messages.fetch_add(1, Ordering::SeqCst);
        let body: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        future::ready(Ok((self.answer)(body["id"].clone()))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// An answer: a task in `state`, with the agent's status text.
fn task_in(state: &str) -> Answer {
    let state = state.to_owned();
    Arc::new(move |id| {
        let status = json!({
            "state": state,
            "message": { "messageId": "s1", "role": "ROLE_AGENT", "parts": [{ "text": "No rooms left." }] },
        });
        let task = json!({ "id": "task-9", "contextId": "trip-1", "status": status });
        respond_json(200, &json!({ "jsonrpc": "2.0", "id": id, "result": { "task": task } }))
    })
}

/// A model reply that sends `input` to the tool once.
fn call_with(input: &str) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "tool-call", "callId": "c1", "name": "hotels", "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
}

/// The one tool result the model received, and how many messages the agent received.
struct Asked {
    result: Value,
    messages: usize,
}

/// Runs an assistant whose model sends `input` to the tool once: what the result was.
fn ask_with(answer: Answer, input: &str) -> Asked {
    let remote = Arc::new(RemoteAgent { answer, messages: AtomicUsize::new(0) });
    let options: A2aOptions = A2aOptions::new("http://hotels.test", remote.clone());
    let connection = block_on(connect_a2a(options)).expect("connected");
    let scripted = scripted_agent(
        vec![connection.tool.clone()],
        vec![call_with(input), text_turn("No room could be booked.")],
    );
    let result = run(&scripted.agent, "Book a room in Lyon.");
    let results = tool_results_in(&scripted.model, 1);
    // The run goes on: the model read the failure and answered.
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(results.len(), 1, "{results:?}");
    Asked { result: results[0].clone(), messages: remote.messages.load(Ordering::SeqCst) }
}

fn ask(answer: Answer) -> Asked {
    ask_with(answer, r#"{"message":"A room in Lyon."}"#)
}

/// Asserts that `result` is an error with `code`.
fn assert_error(result: &Value, code: &str, label: &str) {
    assert_eq!(
        (result["kind"].as_str(), code_of(result).as_deref()),
        (Some("error"), Some(code)),
        "{label}: {result}"
    );
}

/// given a remote task that ends failed, rejected, canceled or needing credentials, one still
/// submitted or working, a JSON-RPC error, an HTTP 500, and a model input without a string message,
/// when the model calls the tool, then it receives tool_failed naming the state with the agent’s
/// status text, the task id, or the error, and input_invalid with nothing sent; every run goes on
#[test]
fn failures() {
    for state in [
        "TASK_STATE_FAILED",
        "TASK_STATE_REJECTED",
        "TASK_STATE_CANCELED",
        // Credentials come through the headers option, never from a person: not a question.
        "TASK_STATE_AUTH_REQUIRED",
    ] {
        let failed = ask(task_in(state)).result;
        assert_error(&failed, "tool_failed", state);
        let output = failed["output"].to_string();
        assert!(output.contains(state), "{state}: {output}");
        assert!(output.contains("No rooms left."), "{state}: {output}");
    }

    // The blocking reply came back before the task finished: nothing is polled.
    for state in ["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING"] {
        let pending = ask(task_in(state));
        assert_error(&pending.result, "tool_failed", state);
        assert!(pending.result["output"].to_string().contains("task-9"), "{state}");
        assert_eq!(pending.messages, 1, "{state}");
    }

    // Protocol and HTTP errors are named.
    let not_found = ask(Arc::new(|id| {
        let error = json!({ "code": -32001, "message": "Task not found" });
        respond_json(200, &json!({ "jsonrpc": "2.0", "id": id, "error": error }))
    }));
    assert_error(&not_found.result, "tool_failed", "");
    assert!(
        not_found.result["output"].to_string().contains("TaskNotFoundError"),
        "{}",
        not_found.result
    );
    let broken = ask(Arc::new(|_| respond(500, "upstream exploded", "text/plain")));
    assert_error(&broken.result, "tool_failed", "");
    assert!(broken.result["output"].to_string().contains("500"), "{}", broken.result);

    // The model's input has no message: nothing is sent.
    let invalid = ask_with(task_in("TASK_STATE_COMPLETED"), r#"{"city":"Lyon"}"#);
    assert_error(&invalid.result, "input_invalid", "");
    assert_eq!(invalid.messages, 0);
}
