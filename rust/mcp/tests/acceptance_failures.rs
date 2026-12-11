// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP7: what `connect_mcp` and its tool calls do with what they cannot use. Before the
//! connection, a failure is `McpError` `mcp_unavailable` (no other protocol version is tried, no
//! redirect followed, D-51); once connected, every failure is a tool result. The aborted tool call
//! replays the reference's recorded exchange (`conformance/fixtures/mcp/abort.json`), once with the
//! caller driving `RunHandle::residual()` and once dropping it.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream::StreamExt;
use futures::task::{Context, noop_waker_ref};
use lugos_core::{
    AbortController, AgentEvent, ApprovalAnswer, Approvals, BoxError, HttpRequest, HttpResponse,
    HttpTransport, RunOptions, StopReason, ToolContext, ToolOutput,
};
use lugos_mcp::{McpError, McpOptions, connect_mcp};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use support::{
    McpServer, Recorded, Replay, agent, call_once, call_turn, code_of, fixture, form,
    input_required, json_response, outputs, requests_of, response, scripted_agent, text_result,
    text_turn, through_json, tool, turns_of, yes_no,
};

const URL: &str = "http://tools.test/mcp";

fn connect(
    transport: Arc<dyn HttpTransport>,
    adjust: impl FnOnce(&mut McpOptions),
) -> Result<lugos_mcp::McpConnection, McpError> {
    let mut options = McpOptions::new(URL, transport);
    adjust(&mut options);
    block_on(connect_mcp(options))
}

/// A 307 to another URL, whatever the request, with a body a client could misread.
fn redirect(recorded: &Recorded) -> HttpResponse {
    let result = json!({ "resultType": "complete", "supportedVersions": ["2026-07-28"], "tools": [], "content": [] });
    let body = json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "result": result });
    let headers = [("location", "http://elsewhere.test/mcp"), ("content-type", "application/json")];
    response(307, &headers, &body.to_string())
}

/// The arguments, as structured content.
fn echo(
    _: &str,
    args: &serde_json::Map<String, Value>,
    _: &support::Retry,
) -> Option<Result<Value, String>> {
    Some(Ok(json!({ "content": [], "structuredContent": args })))
}

/// A transport whose every request fails, as an unreachable server.
struct Unreachable(Mutex<Vec<HttpRequest>>);

impl HttpTransport for Unreachable {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.0.lock().expect("unpoisoned").push(request);
        future::ready(Err::<HttpResponse, BoxError>("connection refused".into())).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// FR-RPP7: given a transport that returns Err; a server answering another protocol version; a
/// 3xx at connection and to a tools/call; an SSE body and a JSON body; an answer with another id
/// and one without an id; a JSON-RPC error; a reserved _meta key; an effects key no tool has; a
/// carry lugos did not write; an approved answer without content; max_rounds exceeded; max_rounds
/// 0, when connect_mcp connects and tool calls run, then mcp_unavailable (no second version
/// tried); mcp_unavailable, then tool_failed, nothing followed (D-51); both bodies read alike; the
/// request fails at once with the D-52 text; a failed tool result; the reserved key fails the tool
/// call; config_invalid; tool_failed; input_invalid; the reference's round-limit result;
/// config_invalid with the reference's text
#[test]
fn fr_rpp7_what_connect_mcp_cannot_use() {
    // A transport that returns Err: mcp_unavailable, after one attempt.
    let unreachable = Arc::new(Unreachable(Mutex::default()));
    let error = connect(unreachable.clone(), |_| {}).err();
    assert_eq!(error.as_ref().map(McpError::code), Some("mcp_unavailable"));
    assert_eq!(
        error.map(|e| e.message().to_owned()),
        Some(format!("MCP server {URL}: Version negotiation probe failed: connection refused"))
    );
    assert_eq!(unreachable.0.lock().expect("unpoisoned").len(), 1);

    // Another protocol version, offered by discovery or by a -32022 error: no second version.
    let older = |recorded: &Recorded, _: usize| {
        let result = json!({ "resultType": "complete", "supportedVersions": ["2025-11-25"] });
        Some(json_response(
            &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "result": result }),
            200,
        ))
    };
    let unsupported = |recorded: &Recorded, _: usize| {
        let error = json!({ "code": -32022, "message": "Unsupported", "data": { "supported": ["2025-11-25"] } });
        Some(json_response(
            &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "error": error }),
            400,
        ))
    };
    for server in [
        McpServer::new("older", vec![]).with_wire(older),
        McpServer::new("older", vec![]).with_wire(unsupported),
    ] {
        let server = Arc::new(server);
        assert_eq!(
            connect(server.clone(), |_| {}).err().map(|e| e.code()),
            Some("mcp_unavailable")
        );
        let versions: Vec<_> =
            server.requests().iter().map(|r| r.header("mcp-protocol-version")).collect();
        assert_eq!(versions, [Some("2026-07-28".to_owned())]);
    }

    // A 3xx at connection: mcp_unavailable, the redirect not followed.
    let moved =
        Arc::new(McpServer::new("moved", vec![]).with_wire(|recorded, _| Some(redirect(recorded))));
    let error = connect(moved.clone(), |_| {}).err().expect("refused");
    assert_eq!(error.code(), "mcp_unavailable");
    assert!(error.message().contains("HTTP 307, a redirect lugos does not follow"), "{error}");
    assert_eq!(moved.requests().iter().map(|r| r.request.url.clone()).collect::<Vec<_>>(), [URL]);

    // A 3xx to a tools/call: tool_failed, the redirect not followed.
    let later = Arc::new(
        McpServer::new("later", vec![tool("echo", None, json!({}))]).answering(echo).with_wire(
            |recorded, _| (recorded.method() == Some("tools/call")).then(|| redirect(recorded)),
        ),
    );
    let connection = connect(later.clone(), |_| {}).expect("connected");
    let failed = call_once(&connection.tools, "echo", json!({ "a": 1 }));
    assert_eq!(code_of(&failed[0]), Some("tool_failed"));
    assert!(
        failed[0]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("HTTP 307, a redirect lugos does not follow")
    );
    assert_eq!(later.calls("tools/call").len(), 1);
    assert!(later.requests().iter().all(|r| r.request.url == URL));

    // An SSE body and a JSON body read alike.
    let read: Vec<Vec<Value>> = [true, false]
        .into_iter()
        .map(|sse| {
            let server =
                McpServer::new("echo", vec![tool("echo", None, json!({}))]).answering(echo);
            let server = Arc::new(if sse { server.streaming() } else { server });
            let connection = connect(server, |_| {}).expect("connected");
            call_once(&connection.tools, "echo", json!({ "a": [1, "é"] }))
        })
        .collect();
    assert_eq!(read, [vec![json!({ "a": [1, "é"] })], vec![json!({ "a": [1, "é"] })]]);

    // An answer whose id is another request's, or missing, answers nothing (D-52), at once.
    for id in [json!("lugos-other:0"), json!(0), Value::Null] {
        let stray = move |method: &'static str| {
            let id = id.clone();
            move |recorded: &Recorded, _: usize| {
                (recorded.method() == Some(method)).then(|| {
                    let result = json!({ "resultType": "complete", "tools": [], "content": [] });
                    let mut message = json!({ "jsonrpc": "2.0", "result": result });
                    if !id.is_null() {
                        message["id"] = id.clone();
                    }
                    json_response(&message, 200)
                })
            }
        };
        let listing = Arc::new(
            McpServer::new("stray", vec![tool("echo", None, json!({}))])
                .with_wire(stray("tools/list")),
        );
        let error = connect(listing, |_| {}).err().expect("refused");
        assert_eq!(error.code(), "mcp_unavailable");
        assert!(
            error.message().contains("Received a response for an unknown message ID: "),
            "{error}"
        );
        let calling = Arc::new(
            McpServer::new("stray", vec![tool("echo", None, json!({}))])
                .with_wire(stray("tools/call")),
        );
        let connection = connect(calling, |_| {}).expect("connected");
        let failed = call_once(&connection.tools, "echo", json!({}));
        assert_eq!(code_of(&failed[0]), Some("tool_failed"));
        assert!(
            failed[0]["message"]
                .as_str()
                .unwrap_or_default()
                .starts_with("Received a response for an unknown message ID: ")
        );
    }

    // A JSON-RPC error: a failed tool result carrying the server's message.
    let broken = Arc::new(
        McpServer::new("broken", vec![tool("echo", None, json!({}))])
            .answering(|_, _, _| Some(Err("the database is down".to_owned()))),
    );
    let connection = connect(broken, |_| {}).expect("connected");
    let failed = call_once(&connection.tools, "echo", json!({}));
    assert_eq!(failed, [json!({ "code": "tool_failed", "message": "the database is down" })]);

    // A reserved _meta key fails the tool call, before anything is sent; another key goes out.
    let server =
        Arc::new(McpServer::new("echo", vec![tool("echo", None, json!({}))]).answering(echo));
    let connection = connect(server.clone(), |options| {
        options.meta = Some(Arc::new(|_: &ToolContext| {
            vec![("io.modelcontextprotocol/clientInfo".to_owned(), "mine".to_owned())]
        }));
    })
    .expect("connected");
    let failed = call_once(&connection.tools, "echo", json!({}));
    assert_eq!(
        failed,
        [
            json!({ "code": "tool_failed", "message": "meta returns io.modelcontextprotocol/clientInfo, a key the MCP protocol reserves" })
        ]
    );
    assert!(server.calls("tools/call").is_empty());
    let allowed =
        Arc::new(McpServer::new("echo", vec![tool("echo", None, json!({}))]).answering(echo));
    let connection = connect(allowed.clone(), |options| {
        options.meta = Some(Arc::new(|_: &ToolContext| {
            vec![("example.com/trace".to_owned(), "t-1".to_owned())]
        }));
    })
    .expect("connected");
    call_once(&connection.tools, "echo", json!({}));
    assert_eq!(allowed.calls("tools/call")[0].params()["_meta"]["example.com/trace"], "t-1");

    // An effects key no tool has.
    let error =
        connect(Arc::new(McpServer::new("echo", vec![tool("echo", None, json!({}))])), |options| {
            options.effects.insert("nope".to_owned(), lugos_core::Effect::Read);
        })
        .err()
        .expect("refused");
    assert_eq!(
        (error.code(), error.message()),
        ("config_invalid", "effects names \"nope\", which the MCP server does not list")
    );

    // max_rounds 0: config_invalid with the reference's text, nothing sent.
    let quiet = Arc::new(McpServer::new("quiet", vec![]));
    let error = connect(quiet.clone(), |options| options.max_rounds = 0).err().expect("refused");
    assert_eq!(
        (error.code(), error.message()),
        ("config_invalid", "maxRounds must be a positive integer, not 0")
    );
    assert!(quiet.requests().is_empty());

    rounds();
}

/// A carry lugos did not write, an approved answer without content and max_rounds exceeded.
fn rounds() {
    let asking = |_: &str, _: &serde_json::Map<String, Value>, retry: &support::Retry| {
        Some(Ok(match retry.input_responses {
            None => {
                input_required(Some(json!({ "confirm": form("Sure?", yes_no()) })), Some("state-1"))
            }
            Some(_) => text_result("done"),
        }))
    };
    let server =
        Arc::new(McpServer::new("asker", vec![tool("ask", None, json!({}))]).answering(asking));
    let connection = connect(server.clone(), |options| options.max_rounds = 1).expect("connected");
    let (asker, _) = agent(
        &connection.tools,
        vec![call_turn(&[("ask", json!({}))]), text_turn("Done."), text_turn("Done.")],
    );
    let asked = block_on(asker.run("Go.", RunOptions::default()).expect("a run").result());
    let state = asked.state.expect("interrupted");
    let request = state.approvals[0].clone();

    // A carry lugos did not write: tool_failed, nothing sent.
    let mut edited = serde_json::to_value(&state).expect("JSON");
    edited["approvals"][0]["carry"] = json!({ "pending": "confirm" });
    let foreign = through_json(&serde_json::from_value(edited).expect("a state"));
    let approvals: Approvals = [(
        request.request_id.clone(),
        ApprovalAnswer::Approved { input: None, content: Some(json!({ "ok": true })) },
    )]
    .into();
    let carried =
        outputs(asker.resume(&foreign, approvals, RunOptions::default()).expect("a resume"));
    assert_eq!(
        carried,
        [
            json!({ "code": "tool_failed", "message": "the MCP call’s carry is not one lugos wrote" })
        ]
    );
    assert_eq!(server.calls("tools/call").len(), 1);

    // An approved answer without content: the tool call ends input_invalid, nothing sent.
    let mut ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    ctx.carry = request.carry.clone();
    let output = block_on(connection.tools[0].execute(json!({}), ctx)).expect("an output");
    let ToolOutput::Error(error) = output else { panic!("an error, not {output:?}") };
    assert_eq!(serde_json::to_value(error.code).expect("JSON"), "input_invalid");
    // The reference's text, with lugos-hitl's issue for an absent answer (M22 T9, judgment S6).
    assert_eq!(error.message, "the answer does not fit the form: content must be an object");
    assert_eq!(server.calls("tools/call").len(), 1);

    // max_rounds exceeded: the reference's round-limit result.
    let endless = |_: &str, _: &serde_json::Map<String, Value>, retry: &support::Retry| {
        let state = format!(
            "{}+",
            retry.request_state.as_ref().and_then(Value::as_str).unwrap_or_default()
        );
        Some(Ok(input_required(None, Some(&state))))
    };
    let rounds =
        Arc::new(McpServer::new("endless", vec![tool("ask", None, json!({}))]).answering(endless));
    let connection = connect(rounds.clone(), |options| options.max_rounds = 3).expect("connected");
    let limited = call_once(&connection.tools, "ask", json!({}));
    assert_eq!(
        limited,
        [
            json!({ "code": "tool_failed", "message": "the MCP server asked for input more than 3 times" })
        ]
    );
    assert_eq!(rounds.calls("tools/call").len(), 4);
}

/// FR-RPP7: given the abort.json tool call aborted in flight, once with the caller driving
/// RunHandle::residual() and once dropping it, when the run is aborted, then in both abort cases
/// the run ends aborted, the in-flight send future is dropped, and the requests equal the
/// fixture's three
#[test]
fn fr_rpp7_a_tool_call_aborted_in_flight() {
    let fixture = fixture("abort.json");
    for drive in [true, false] {
        let replay = Replay::new(&fixture["exchanges"]);
        let mut options = McpOptions::new(fixture["url"].as_str().expect("a URL"), replay.clone());
        options.ids = Arc::new(sequential_ids(fixture["ids"].as_str().expect("ids")));
        let connection = block_on(connect_mcp(options)).expect("connected");
        let (agent, _) =
            scripted_agent(&connection.tools, turns_of(&fixture["script"]), "cf-", "assistant", 2);
        let controller = AbortController::new();
        let mut run = RunOptions::default();
        run.signal = Some(controller.signal());
        let mut handle = agent.run("Wait.", run).expect("a run");
        let residual = handle.residual();
        let mut context = Context::from_waker(noop_waker_ref());
        let mut seen = Vec::new();
        for _ in 0..1000 {
            if replay.in_flight.load(Ordering::SeqCst) {
                break;
            }
            if let std::task::Poll::Ready(Some(event)) = handle.poll_next_unpin(&mut context) {
                seen.push(event);
            }
        }
        assert!(replay.in_flight.load(Ordering::SeqCst), "the tools/call request is in flight");
        controller.abort();
        seen.extend(block_on(handle.collect::<Vec<AgentEvent>>()));
        let result = lugos_core::RunResult::from_events(&seen);
        assert_eq!(result.stop_reason, Some(StopReason::Aborted), "drive: {drive}");
        assert_eq!(json!(result.stop_reason), fixture["stopReason"]);
        assert!(!replay.dropped.load(Ordering::SeqCst), "the request is still in flight");
        if drive {
            block_on(residual);
        } else {
            drop(residual);
        }
        assert!(replay.dropped.load(Ordering::SeqCst), "drive: {drive}");
        assert_eq!(replay.sent().len() as u64, fixture["afterAbort"].as_u64().expect("a count"));
        assert_eq!(replay.sent(), requests_of(&fixture["exchanges"]));
    }
}
