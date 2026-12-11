// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/follow-rounds-of-questions.test.ts
//!
//! Task: follow a server that asks several questions, or asks again, during one tool call, and
//! bound how many rounds it may take with `max_rounds`. Each `input_required` result counts as
//! one round; the requests lugos does not answer end the tool call as a value.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, ApprovalAnswer, Approvals, RunOptions, RunResult, StopReason};
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{
    McpServer, Recorded, Retry, call_turn, code_of, form, input_required, json_response,
    scripted_agent, text_result, text_turn, tool, yes_no,
};

const URL: &str = "http://deployer.test/mcp";

/// A form with another question: MCP's string enum primitive.
fn region() -> Value {
    json!({
        "type": "object",
        "properties": { "region": { "type": "string", "enum": ["eu", "us"] } },
        "required": ["region"],
    })
}

/// The questions asked, what the model received and what every tools/call carried.
struct Answered {
    asked: Vec<String>,
    outputs: Vec<Value>,
    retries: Vec<(Option<Value>, Option<Value>)>,
}

/// Runs an agent that calls `deploy` once, resuming it approved each time it interrupts, as an
/// operator answering every question would: `answer` gives the content for a question's message.
fn deploy_answering_all(
    server: Arc<McpServer>,
    max_rounds: u32,
    answer: fn(&str) -> Value,
) -> Answered {
    let mut options = McpOptions::<()>::new(URL, server.clone());
    options.max_rounds = max_rounds;
    let connection = block_on(connect_mcp(options)).expect("connected");
    let script = vec![call_turn(&[("deploy", json!({}))]), text_turn("Done.")];
    let (agent, _) = scripted_agent(&connection.tools, script, "rel-", "release", 2);
    let (mut asked, mut outputs) = (Vec::new(), Vec::new());
    let mut run = agent.run("Ship it.", RunOptions::default()).expect("a run");
    loop {
        let events: Vec<AgentEvent> = block_on(futures::StreamExt::collect(run));
        outputs.extend(events.iter().filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.output.clone()),
            _ => None,
        }));
        let result = RunResult::from_events(&events);
        let state = match (result.stop_reason, result.state) {
            (Some(StopReason::Interrupted), Some(state)) => state,
            (reason, _) => {
                assert_eq!(reason, Some(StopReason::End));
                break;
            }
        };
        let mut approvals = Approvals::new();
        for request in &state.approvals {
            let message =
                request.elicitation.as_ref().map(|form| form.message.clone()).unwrap_or_default();
            let content = Some(answer(&message));
            approvals.insert(
                request.request_id.clone(),
                ApprovalAnswer::Approved { input: None, content },
            );
            asked.push(message);
        }
        run = agent.resume(&state, approvals, RunOptions::default()).expect("a resume");
    }
    connection.close();
    let retries = server
        .calls("tools/call")
        .iter()
        .map(|recorded| {
            let params = recorded.params();
            (params.get("inputResponses").cloned(), params.get("requestState").cloned())
        })
        .collect();
    Answered { asked, outputs, retries }
}

fn ok(_: &str) -> Value {
    json!({ "ok": true })
}

/// A server whose deploy tool answers with `answer`, given what the request carries.
fn deploy_server(
    answer: impl Fn(&str, &Map<String, Value>, &Retry) -> Option<Result<Value, String>>
    + Send
    + Sync
    + 'static,
) -> Arc<McpServer> {
    Arc::new(
        McpServer::new("deployer", vec![tool("deploy", Some("Deploys the release."), json!({}))])
            .answering(answer),
    )
}

/// A server answering tools/call by hand on the wire with `result`.
fn wire_server(result: Value) -> Arc<McpServer> {
    let server =
        McpServer::new("deployer", vec![tool("deploy", Some("Deploys the release."), json!({}))]);
    Arc::new(server.with_wire(move |recorded: &Recorded, _| {
        (recorded.method() == Some("tools/call")).then(|| {
            json_response(
                &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "result": result }),
                200,
            )
        })
    }))
}

fn codes(outputs: &[Value]) -> Vec<Option<&str>> {
    outputs.iter().map(code_of).collect()
}

fn accepted(content: Value) -> Value {
    json!({ "action": "accept", "content": content })
}

/// FR-MCP7: given servers asking two questions at once, a bare requestState, too many rounds, a URL-mode question, a sampling request and a nested form, when runs answer each interrupt, then questions come in key order and go back under their keys, the bare state is retried, the rest give tool_failed
#[test]
fn fr_mcp7_rounds_of_questions() {
    // Two questions in one result, listed out of key order, each with its own form: one
    // interrupt each, then one retry with each answer under its own question's key.
    let two_questions = |_: &str, _: &Map<String, Value>, retry: &Retry| {
        Some(Ok(match retry.input_responses {
            None => input_required(
                Some(
                    json!({ "second": form("Which region?", region()), "first": form("Deploy?", yes_no()) }),
                ),
                None,
            ),
            Some(_) => text_result("both answered"),
        }))
    };
    let answers = |message: &str| match message {
        "Deploy?" => json!({ "ok": true }),
        "Which region?" => json!({ "region": "eu" }),
        _ => Value::Null,
    };
    let two = deploy_answering_all(deploy_server(two_questions), 10, answers);
    assert_eq!(two.asked, ["Deploy?", "Which region?"]);
    let both = json!({ "first": accepted(json!({ "ok": true })), "second": accepted(json!({ "region": "eu" })) });
    assert_eq!(two.retries, [(None, None), (Some(both), None)]);
    assert_eq!(two.outputs, [json!([{ "type": "text", "text": "both answered" }])]);

    // Each answer is checked against its own question's form: the boolean answer given to the
    // region question ends the tool call with input_invalid, and no retry is sent.
    let mixed = deploy_answering_all(deploy_server(two_questions), 10, ok);
    assert_eq!(mixed.asked, ["Deploy?", "Which region?"]);
    assert_eq!(mixed.retries.len(), 1);
    assert_eq!(codes(&mixed.outputs), [Some("input_invalid")]);

    // A requestState and no question: retried at once with it, without interrupt.
    let bare_state = |_: &str, _: &Map<String, Value>, retry: &Retry| {
        Some(Ok(match retry.request_state {
            None => input_required(None, Some("step-1")),
            Some(_) => text_result("resumed"),
        }))
    };
    let bare = deploy_answering_all(deploy_server(bare_state), 10, ok);
    assert!(bare.asked.is_empty());
    assert_eq!(bare.retries, [(None, None), (None, Some(json!("step-1")))]);
    assert_eq!(bare.outputs, [json!([{ "type": "text", "text": "resumed" }])]);

    // max_rounds 2: two input_required results are accepted, the third ends the tool call.
    let growing = |_: &str, _: &Map<String, Value>, retry: &Retry| {
        let state = retry.request_state.as_ref().and_then(Value::as_str).unwrap_or_default();
        Some(Ok(input_required(None, Some(&format!("{state}+")))))
    };
    let endless = deploy_answering_all(deploy_server(growing), 2, ok);
    assert!(endless.asked.is_empty());
    let states: Vec<Option<Value>> = endless.retries.into_iter().map(|(_, state)| state).collect();
    assert_eq!(states, [None, Some(json!("+")), Some(json!("++"))]);
    assert_eq!(codes(&endless.outputs), [Some("tool_failed")]);

    let asking = |_: &str, _: &Map<String, Value>, _: &Retry| {
        Some(Ok(input_required(Some(json!({ "again": form("Again?", yes_no()) })), None)))
    };
    let again = deploy_answering_all(deploy_server(asking), 2, ok);
    assert_eq!(again.asked, ["Again?", "Again?"]);
    let answered = Some(json!({ "again": accepted(json!({ "ok": true })) }));
    assert_eq!(again.retries, [(None, None), (answered.clone(), None), (answered, None)]);
    assert_eq!(codes(&again.outputs), [Some("tool_failed")]);

    // What lugos does not answer, written by hand on the wire.
    let unanswered = [
        (
            "url",
            json!({
                "method": "elicitation/create",
                "params": {
                    "mode": "url",
                    "message": "Sign in",
                    "url": "https://example.invalid/login",
                    "elicitationId": "e-1",
                },
            }),
        ),
        (
            "sampling",
            json!({
                "method": "sampling/createMessage",
                "params": {
                    "messages": [{ "role": "user", "content": { "type": "text", "text": "Capital of France?" } }],
                    "maxTokens": 10,
                },
            }),
        ),
        (
            "nested",
            json!({
                "method": "elicitation/create",
                "params": {
                    "message": "Where?",
                    "requestedSchema": {
                        "type": "object",
                        "properties": { "address": { "type": "object", "properties": { "city": { "type": "string" } } } },
                    },
                },
            }),
        ),
    ];
    for (name, request) in unanswered {
        let mut requests = Map::new();
        requests.insert(name.to_owned(), request);
        let refused = deploy_answering_all(
            wire_server(input_required(Some(Value::Object(requests)), Some("kept"))),
            10,
            ok,
        );
        assert!(refused.asked.is_empty(), "{name}");
        assert_eq!(refused.retries.len(), 1, "{name}");
        assert_eq!(codes(&refused.outputs), [Some("tool_failed")], "{name}");
        assert!(refused.outputs[0]["message"].is_string(), "{name}");
    }
}

/// given a server that keeps answering input_required and no maxRounds, when a run calls its tool, then lugos sends 10 rounds and the 11th input_required ends the tool call with tool_failed
#[test]
fn the_default_max_rounds() {
    let server = wire_server(input_required(None, Some("again")));
    let connection =
        block_on(connect_mcp(McpOptions::<()>::new(URL, server.clone()))).expect("connected");
    let script = vec![call_turn(&[("deploy", json!({}))]), text_turn("Done.")];
    let (agent, _) = scripted_agent(&connection.tools, script, "rel-", "release", 2);
    let outputs = support::outputs(agent.run("Ship it.", RunOptions::default()).expect("a run"));
    connection.close();
    assert_eq!(server.calls("tools/call").len(), 11);
    assert_eq!(codes(&outputs), [Some("tool_failed")]);
}
