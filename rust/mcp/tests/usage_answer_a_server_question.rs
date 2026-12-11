// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/answer-a-server-question.test.ts
//!
//! Task: answer a question a server asks during a tool call (an input-required round). The tool
//! call returns the question to the user, the run is interrupted, and an approved resume, from the
//! state read back from JSON over a new connection, sends the answer with the server's
//! `requestState`. This file shows what the retry sends, and what happens to an answer the form
//! refuses, to a denied question and to a state the server no longer accepts.

mod support;

use futures::executor::block_on;
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, BoxError, HttpRequest, HttpResponse, HttpTransport,
    RunHandle, RunOptions, StopReason, ToolResult,
};
use lugos_mcp::{McpConnection, McpOptions, connect_mcp};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{
    McpServer, Recorded, Retry, call_turn, events, form, input_required, json_response,
    scripted_agent, text_result, text_turn, through_json, tool, yes_no,
};

const URL: &str = "http://deployer.test/mcp";

/// A deployer whose tool asks one form question with `state`, and deploys once answered; `ran`
/// counts the tool calls it handled.
fn deployer(ran: &Arc<AtomicUsize>, message: &str, state: &str) -> McpServer {
    let (ran, message, state) = (ran.clone(), message.to_owned(), state.to_owned());
    let deploy = tool("deploy", Some("Deploys the release."), json!({}));
    McpServer::new("deployer", vec![deploy]).answering(
        move |_: &str, _: &Map<String, Value>, retry: &Retry| {
            ran.fetch_add(1, Ordering::SeqCst);
            Some(Ok(
                match retry.input_responses.as_ref().and_then(|responses| responses.get("confirm"))
                {
                    None => input_required(
                        Some(json!({ "confirm": form(&message, yes_no()) })),
                        Some(&state),
                    ),
                    Some(answer) => text_result(&format!("deployed: {answer}")),
                },
            ))
        },
    )
}

fn connect(transport: Arc<dyn HttpTransport>) -> McpConnection {
    block_on(connect_mcp(McpOptions::new(URL, transport))).expect("connected")
}

/// The tool results of a run.
fn results(handle: RunHandle) -> (Vec<ToolResult>, Option<StopReason>) {
    let events = events(handle);
    let results = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect();
    (results, lugos_core::RunResult::from_events(&events).stop_reason)
}

fn answered(request_id: &str, answer: ApprovalAnswer) -> Approvals {
    [(request_id.to_owned(), answer)].into()
}

fn approved(content: Value) -> ApprovalAnswer {
    ApprovalAnswer::Approved { input: None, content: Some(content) }
}

/// A transport answering every `tools/call` with a JSON-RPC error, the server's other requests
/// through `server`: the server no longer accepts the saved `requestState`.
struct Expired(Arc<McpServer>);

impl HttpTransport for Expired {
    fn send(
        &self,
        request: HttpRequest,
    ) -> futures::future::BoxFuture<'static, Result<HttpResponse, BoxError>> {
        use futures::FutureExt;
        let body: Value = serde_json::from_slice(&request.body).unwrap_or_default();
        if body["method"] != "tools/call" {
            return self.0.send(request);
        }
        let error = json!({ "code": -32602, "message": "requestState expired, ask again" });
        futures::future::ready(Ok(json_response(
            &json!({ "jsonrpc": "2.0", "id": body["id"], "error": error }),
            200,
        )))
        .boxed()
    }

    fn sleep(&self, ms: u64) -> futures::future::BoxFuture<'static, ()> {
        self.0.sleep(ms)
    }
}

/// FR-MCP6: given a server whose tool asks one form question with a requestState, when a new
/// connection resumes the run from JSON approved, then it ends end, the retry carries the answer
/// under its key with that requestState and its own JSON-RPC id, and a resume after the state
/// expired gives tool_failed
#[test]
fn fr_mcp6_answer_a_server_question() {
    let state = " eyJub25jZSI6MX0=.sig {\"not\":\"parsed\"} "; // opaque: sent back byte for byte
    let ran = Arc::new(AtomicUsize::new(0));
    let server = Arc::new(deployer(&ran, "Deploy to production?", state));
    // Each process defines the agent over its own connection's tools.
    let first = connect(server.clone());
    let (agent, _) = scripted_agent(
        &first.tools,
        vec![call_turn(&[("deploy", json!({ "env": "prod" }))])],
        "r-",
        "release",
        2,
    );
    let asked = block_on(agent.run("Ship it.", RunOptions::default()).expect("a run").result());
    first.close();
    assert_eq!(asked.stop_reason, Some(StopReason::Interrupted));
    let saved = asked.state.expect("a state");

    // Later, maybe in another process: a new connection lists the tools again.
    let restored = through_json(&saved);
    let question = restored.approvals[0].clone();
    let elicitation = question.elicitation.clone().expect("a question");
    assert_eq!(elicitation.message, "Deploy to production?");
    assert_eq!(Value::Object(elicitation.requested_schema), yes_no());
    let second = connect(server.clone());
    let (agent, _) =
        scripted_agent(&second.tools, vec![text_turn("Released.")], "r-", "release", 2);
    let resumed = agent.resume(
        &restored,
        answered(&question.request_id, approved(json!({ "ok": true }))),
        RunOptions::default(),
    );
    let (outputs, stop) = results(resumed.expect("a resume"));
    second.close();

    assert_eq!(stop, Some(StopReason::End));
    let accepted = json!({ "confirm": { "action": "accept", "content": { "ok": true } } });
    let text = format!("deployed: {}", accepted["confirm"]);
    assert_eq!(
        outputs.iter().map(|result| result.output.clone()).collect::<Vec<_>>(),
        [json!([{ "type": "text", "text": text }])]
    );
    assert_eq!(ran.load(Ordering::SeqCst), 2);
    let calls: Vec<Recorded> = server.calls("tools/call");
    assert_eq!(calls.len(), 2);
    let (call, retry) = (calls[0].params(), calls[1].params());
    assert!(!call.contains_key("requestState") && !call.contains_key("inputResponses"));
    assert_eq!(retry["arguments"], json!({ "env": "prod" }));
    assert_eq!(retry["inputResponses"], accepted);
    assert_eq!(retry["requestState"], json!(state));
    // MCP 2026-07-28: the retry's id differs from the first request's, across connections too.
    assert!(!calls[1].body["id"].is_null());
    assert_ne!(calls[1].body["id"], calls[0].body["id"]);
    // The client declares the form elicitation capability only, on every request.
    for recorded in server.requests() {
        let meta = &recorded.params()["_meta"];
        assert_eq!(
            meta["io.modelcontextprotocol/clientCapabilities"],
            json!({ "elicitation": { "form": {} } })
        );
    }

    // Much later, the same saved state is resumed once more, and the server no longer accepts its
    // requestState: it answers the retry with an error, which the model receives as a value.
    let again = through_json(&saved);
    let third = connect(Arc::new(Expired(server.clone())));
    let (agent, _) = scripted_agent(&third.tools, vec![text_turn("Released.")], "r-", "release", 2);
    let late = agent.resume(
        &again,
        answered(&question.request_id, approved(json!({ "ok": true }))),
        RunOptions::default(),
    );
    let (outputs, stop) = results(late.expect("a resume"));
    third.close();

    assert_eq!(stop, Some(StopReason::End));
    assert_eq!(outputs.len(), 1);
    assert_eq!(json!(outputs[0].kind), "error");
    assert_eq!(outputs[0].output["code"], "tool_failed");
    assert!(
        outputs[0].output["message"]
            .as_str()
            .is_some_and(|message| message.contains("requestState expired, ask again"))
    );
    assert_eq!(ran.load(Ordering::SeqCst), 2);
}

/// FR-MCP8: given a resumed approval whose content fails the server’s form (written to the state
/// without the desk), when the run resumes, then the model receives an input_invalid error and no
/// retry is sent; resumed denied with a reason instead, the model receives a denied error carrying
/// that reason and the server is not called again
#[test]
fn fr_mcp8_a_refused_answer_and_a_denial() {
    let ran = Arc::new(AtomicUsize::new(0));
    let server = Arc::new(deployer(&ran, "Deploy?", "kept-by-the-server"));
    let connection = connect(server.clone());
    let script = vec![
        call_turn(&[("deploy", json!({}))]),
        text_turn("Not deployed."),
        text_turn("Not deployed today."),
    ];
    let (agent, _) = scripted_agent(&connection.tools, script, "r-", "release", 2);
    let asked = block_on(agent.run("Ship it.", RunOptions::default()).expect("a run").result());
    let state = asked.state.expect("a state");
    let request_id = state.approvals[0].request_id.clone();

    // lugos-hitl's desk checks the content against the form; written directly, it is checked
    // again before anything is sent.
    let resumed = agent.resume(
        &state,
        answered(&request_id, approved(json!({ "ok": "yes" }))),
        RunOptions::default(),
    );
    let (mut outputs, first) = results(resumed.expect("a resume"));
    // A denial is not sent to the server either: write the reason for the model.
    let denial =
        ApprovalAnswer::Denied { reason: Some("no deploys on Friday".to_owned()), action: None };
    let denied = agent.resume(&state, answered(&request_id, denial), RunOptions::default());
    let (more, second) = results(denied.expect("a resume"));
    outputs.extend(more);
    connection.close();

    assert_eq!((first, second), (Some(StopReason::End), Some(StopReason::End)));
    let outputs: Vec<Value> = outputs.into_iter().map(|result| result.output).collect();
    assert_eq!(outputs.len(), 2);
    assert_eq!(outputs[0]["code"], "input_invalid");
    assert_eq!(outputs[1], json!({ "code": "denied", "message": "no deploys on Friday" }));
    assert_eq!(ran.load(Ordering::SeqCst), 1);
}
