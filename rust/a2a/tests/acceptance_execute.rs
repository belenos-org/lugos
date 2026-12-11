// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/acceptance/execute.test.ts
//!
//! A tool call is one blocking `SendMessage` (ADR 0011, section 8): FR-A2A3 to FR-A2A5, against
//! the in-process server and hand-written wire fixtures. An aborted request is one whose future
//! was dropped before it settled; a Rust signal carries no reason, so a direct `execute` on an
//! aborted signal returns an `Err` and sends nothing (D-3).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future;
use lugos_core::{AbortController, RunOptions, StopReason, ToolContext};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{
    AGENT_URL, CARD_URL, COMPLETE_TEXT, Handler, Keys, RPC_URL, SEND_MESSAGE, TckExecutor,
    TestTransport, agent_card, approved, call_turn, code_of, complete_data, connect_with, failing,
    failure, keyed, parts, respond, run, scripted_agent, server, text_turn, tool_results_in, value,
    wire_fixture,
};

const TOKEN: &str = "Bearer test-token";

fn connect(answer: Handler) -> (Arc<TestTransport>, lugos_a2a::A2aConnection) {
    connect_with(answer, |options| {
        options.headers = Some(Arc::new(|| vec![("Authorization".to_owned(), TOKEN.to_owned())]));
    })
}

fn replying(reply: Value) -> Handler {
    let mut envelope = json!({ "jsonrpc": "2.0", "id": 0 });
    for (key, value) in reply.as_object().cloned().unwrap_or_default() {
        envelope[key] = value;
    }
    wire_fixture(AGENT_URL, agent_card(json!({})), vec![envelope])
}

/// One run of a model that calls `tool` with `turn`, then ends: its result, the tool results of
/// its second request and the number of requests.
fn run_once(
    tool: &Arc<dyn lugos_core::Tool>,
    turn: Vec<lugos_core::ModelStreamPart>,
) -> (lugos_core::RunResult, Vec<Value>, usize) {
    let scripted = scripted_agent(vec![tool.clone()], vec![turn, text_turn("Done.")]);
    let result = run(&scripted.agent, "Ask the remote agent.");
    (result, tool_results_in(&scripted.model, 1), scripted.model.requests().len())
}

/// FR-A2A3: given the connected tool and a script calling it with { message: tck-complete-task
/// weather }, on a server whose executor completes the task with a text artifact and a data
/// artifact, when the run executes it, then the run ends end; the model’s next request holds the
/// value { text, data, taskId, contextId } with the artifact’s text, the data part’s value and the
/// task’s ids as the server recorded them; the one SendMessage request is a POST to the interface
/// URL with method SendMessage, A2A-Version: 1.0, the headers values, and a message with role
/// ROLE_USER, one part { text: tck-complete-task weather }, messageId <idempotencyKey>:0, no taskId
/// or contextId, and configuration.returnImmediately absent or false
#[test]
fn a_completed_task() {
    let executor = TckExecutor::new();
    let (wire, connection) = connect(server(agent_card(json!({})), &executor));
    let keys = Keys::default();
    let tool = keyed(connection.tool, &keys);
    let (result, results, _) =
        run_once(&tool, call_turn("weather", json!("tck-complete-task weather")));

    assert_eq!(result.stop_reason, Some(StopReason::End));
    let seen = executor.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(
        results,
        value(json!({
            "text": COMPLETE_TEXT, "data": [complete_data()],
            "taskId": seen[0].task_id, "contextId": seen[0].context_id,
        }))
    );
    let sent = wire.posts();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].url, RPC_URL);
    assert_eq!(sent[0].rpc_method.as_deref(), Some(SEND_MESSAGE));
    assert_eq!(sent[0].header("A2A-Version").as_deref(), Some("1.0"));
    assert_eq!(sent[0].header("Authorization").as_deref(), Some(TOKEN));
    let key = keys.lock().expect("unpoisoned")[0].clone();
    assert_eq!(
        sent[0].params["message"],
        json!({ "role": "ROLE_USER", "parts": [{ "text": "tck-complete-task weather" }], "messageId": format!("{key}:0") })
    );
    assert_eq!(seen[0].message_id, format!("{key}:0"));
    let immediately = &sent[0].params["configuration"]["returnImmediately"];
    assert!(immediately.is_null() || immediately == &json!(false));
}

/// FR-A2A4: given scripts calling the tool with: tck-message-response (a direct message with a text
/// and a data part); tck-reject-task, tck-fail-task, an executor that throws, tck-cancel-task and
/// tck-auth-required, each with a status message; a hand-written server answering a blocking
/// SendMessage with a task in TASK_STATE_WORKING; a server answering a JSON-RPC error; a 500 with a
/// text body; inputs { message: 3 } and {}, when the runs execute them, then the direct message is
/// a value { text, data } with no taskId; each failing state, the thrown executor (a FAILED task)
/// and AUTH_REQUIRED give a tool_failed error naming the state and holding the status text; WORKING
/// gives a tool_failed error holding the taskId, and no other request follows; the JSON-RPC error
/// gives a tool_failed error naming the error; the 500 gives a tool_failed error; the invalid
/// inputs give input_invalid errors and send no request; every run continues to its next step;
/// nothing throws
#[test]
fn failures_are_tool_results() {
    let (wire, connection) = connect(server(agent_card(json!({})), &TckExecutor::new()));
    let ran = |message: Value| {
        let (result, results, requests) = run_once(&connection.tool, call_turn("weather", message));
        assert_eq!(result.stop_reason, Some(StopReason::End));
        assert_eq!(requests, 2);
        results
    };
    assert_eq!(
        ran(json!("tck-message-response")),
        value(json!({ "text": COMPLETE_TEXT, "data": [complete_data()] }))
    );
    for behaviour in ["tck-reject-task", "tck-fail-task", "tck-cancel-task", "tck-auth-required"] {
        let (state, said) = failing(behaviour).expect("a failing behaviour");
        let message = failure(&ran(json!(format!("{behaviour} weather"))));
        assert!(message.contains(state) && message.contains(said), "{message}");
    }
    assert!(failure(&ran(json!("tck-throw"))).contains("TASK_STATE_FAILED"));

    let before = wire.requests().len();
    let invalid = ran(json!(3));
    assert_eq!(
        (invalid[0]["kind"].clone(), code_of(&invalid[0])),
        (json!("error"), Some("input_invalid".to_owned()))
    );
    let empty = parts(json!([
        { "type": "tool-call", "callId": "call-1", "name": "weather", "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]));
    let (result, nothing, _) = run_once(&connection.tool, empty);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(code_of(&nothing[0]).as_deref(), Some("input_invalid"));
    assert_eq!(wire.requests().len(), before);

    // Hand-written wire fixtures: what the server will not answer.
    let task = json!({ "id": "task-w", "contextId": "ctx-w", "status": { "state": "TASK_STATE_WORKING" } });
    let (working, tool) = connect(replying(json!({ "result": { "task": task } })));
    let (result, stuck, _) = run_once(&tool.tool, call_turn("weather", json!("tck-wait")));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert!(failure(&stuck).contains("task-w"));
    let sent: Vec<(String, String)> =
        working.requests().into_iter().map(|r| (r.method, r.url)).collect();
    assert_eq!(
        sent,
        [("GET".to_owned(), CARD_URL.to_owned()), ("POST".to_owned(), RPC_URL.to_owned())]
    );

    let error = json!({ "error": { "code": -32001, "message": "Task not found: task-0" } });
    let (_, errored) = connect(replying(error));
    let (result, not_found, _) =
        run_once(&errored.tool, call_turn("weather", json!("tck-complete-task")));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert!(failure(&not_found).contains("TaskNotFoundError"));

    let card = server(agent_card(json!({})), &TckExecutor::new());
    let broken: Handler = Arc::new(move |request| {
        if request.method == "GET" {
            card(request)
        } else {
            future::ready(Ok(respond(500, "upstream exploded", "text/plain"))).boxed()
        }
    });
    let (_, broken) = connect(broken);
    let (result, crashed, _) =
        run_once(&broken.tool, call_turn("weather", json!("tck-complete-task")));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert!(failure(&crashed).contains("500"));
}

/// FR-A2A5: given a tool call in flight on tck-wait (the executor waits; the test fetch honours the
/// Request’s signal) when the run’s signal aborts; the same during a resumed round, the taskId
/// known; connection.tool.execute called directly with valid input and a ctx.signal already
/// aborted, when the runs are aborted; execute runs, then the SendMessage request’s signal is
/// aborted and the run ends aborted; no CancelTask or other request follows in either case; the
/// direct execute rejects with exactly the signal’s reason and sends no SendMessage
#[test]
fn aborts() {
    // In flight: the executor waits, and the run's signal aborts then.
    let executor = TckExecutor::new();
    let (wire, first) = connect(server(agent_card(json!({})), &executor));
    let scripted = scripted_agent(
        vec![first.tool.clone()],
        vec![call_turn("weather", json!("tck-wait")), text_turn("Done.")],
    );
    let controller = AbortController::new();
    let stop = controller.clone();
    executor.on_wait(move || stop.abort());
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut handle = scripted.agent.run("Ask the remote agent.", options).expect("the run starts");
    let residual = handle.residual();
    let result = block_on(handle.result());
    block_on(residual);
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    let methods: Vec<String> = wire.requests().into_iter().map(|r| r.method).collect();
    assert_eq!(methods, ["GET", "POST"]);
    assert!(wire.requests()[1].aborted());

    // A resumed round: the follow-up hangs until the run's signal aborts it.
    let asked_executor = TckExecutor::new();
    let inner = server(agent_card(json!({})), &asked_executor);
    let posts = Arc::new(AtomicUsize::new(0));
    let stop = AbortController::new();
    let stopping = stop.clone();
    let hanging: Handler = Arc::new(move |request| {
        let post = request.method == "POST";
        if post && posts.fetch_add(1, Ordering::SeqCst) == 1 {
            stopping.abort();
            return future::pending().boxed();
        }
        inner(request)
    });
    let (resumed, connection) = connect(hanging);
    let asking = scripted_agent(
        vec![connection.tool.clone()],
        vec![call_turn("weather", json!("tck-input-required weather")), text_turn("Done.")],
    );
    let asked = run(&asking.agent, "Ask the remote agent.");
    assert_eq!(asked.stop_reason, Some(StopReason::Interrupted));
    let state = asked.state.expect("a state");
    let mut options = RunOptions::default();
    options.signal = Some(stop.signal());
    let mut again = asking
        .agent
        .resume(&state, approved(&state, json!({ "reply": "Paris" })), options)
        .expect("resumes");
    let residual = again.residual();
    let result = block_on(again.result());
    drop(residual);
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    let posted = resumed.posts();
    let methods: Vec<Option<String>> = posted.iter().map(|r| r.rpc_method.clone()).collect();
    assert_eq!(methods, [Some(SEND_MESSAGE.to_owned()), Some(SEND_MESSAGE.to_owned())]);
    assert_eq!(posted[1].params["message"]["taskId"], json!(asked_executor.seen()[0].task_id));
    assert!(posted[1].aborted());
    assert_eq!(resumed.refused(), Vec::<String>::new());
    assert_eq!(wire.refused(), Vec::<String>::new());

    // A direct execute on an aborted signal: an error, and nothing is sent.
    let direct = AbortController::new();
    direct.abort();
    let before = wire.requests().len();
    let mut ctx = ToolContext::new(Arc::new(()), 1, "call-1".to_owned(), "run-1:1:0".to_owned());
    ctx.signal = direct.signal();
    let outcome = block_on(first.tool.execute(json!({ "message": "tck-complete-task" }), ctx));
    assert!(outcome.is_err());
    assert_eq!(wire.requests().len(), before);
}
