// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/refuse-a-redirect.test.ts
//!
//! Task: make sure requests and credentials go only to the server URL you gave. The guide's
//! "Failure cases" section says it: no redirect is followed, on the server's origin or elsewhere,
//! so a 3xx answer cannot carry a request and its `authorization` header to a URL you did not
//! name. At connection the redirect is an unavailable server; during a tool call the model
//! receives a `tool_failed` error. The transport below returns the 3xx as it came, so a client
//! that followed it would send a second request.

mod support;

use lugos_core::{AgentEvent, RunOptions, StopReason};
use lugos_mcp::{McpConnection, McpError, McpOptions, connect_mcp};
use serde_json::json;
use std::sync::Arc;
use support::{McpServer, call_turn, events, response, scripted_agent, text_turn, tool};

const URL: &str = "http://tickets.test/mcp";
/// A same-origin 307 keeps the method and the body: a client allowed to follow it re-POSTs.
const REDIRECTS: [(u16, &str); 2] =
    [(307, "http://tickets.test/mcp/v2"), (302, "http://elsewhere.test/mcp")];

/// A server listing one tool, `open`, that answers the JSON-RPC method `redirected` with `status`
/// to `location`.
fn redirecting(redirected: &'static str, status: u16, location: &'static str) -> Arc<McpServer> {
    let server = McpServer::new("tickets", vec![tool("open", None, json!({}))]);
    Arc::new(server.with_wire(move |recorded, _| {
        (recorded.method() == Some(redirected))
            .then(|| response(status, &[("location", location)], ""))
    }))
}

/// Connects to `server` with the caller's credentials, read at each request.
fn connect(server: &Arc<McpServer>) -> Result<McpConnection, McpError> {
    let mut options = McpOptions::new(URL, server.clone());
    options.headers =
        Some(Arc::new(|| vec![("authorization".to_owned(), "Bearer secret".to_owned())]));
    futures::executor::block_on(connect_mcp(options))
}

/// The URL, JSON-RPC method and authorization header of each request `server` received.
fn sent(server: &McpServer) -> Vec<(String, Option<String>, Option<String>)> {
    let requests = server.requests();
    let each = requests.iter().map(|recorded| {
        let method = recorded.method().map(str::to_owned);
        (recorded.request.url.clone(), method, recorded.header("authorization"))
    });
    each.collect()
}

/// given a server answering its first request with a same-origin 307 or a cross-origin 302, when
/// connectMcp connects with credentials, then it rejects with LugosError code mcp_unavailable
/// naming the redirect, and no second request is sent
#[test]
fn a_redirect_at_connection_is_refused() {
    for (status, location) in REDIRECTS {
        let server = redirecting("server/discover", status, location);
        let error = connect(&server).err().expect("refused");
        assert_eq!(error.code(), "mcp_unavailable", "{status}");
        let named = format!("HTTP {status}, a redirect lugos does not follow");
        assert!(error.message().contains(&named), "{error}");
        let expected =
            (URL.to_owned(), Some("server/discover".to_owned()), Some("Bearer secret".to_owned()));
        assert_eq!(sent(&server), [expected], "{status}");
    }
}

/// given a connected server answering a tools/call with a same-origin 307 or a cross-origin 302,
/// when a run calls its tool, then the model receives a tool_failed error naming the redirect, the
/// run goes on, and the tools/call is sent once, to the server URL only
#[test]
fn a_redirect_during_a_tool_call_is_a_tool_failure() {
    for (status, location) in REDIRECTS {
        let server = redirecting("tools/call", status, location);
        let connection = connect(&server).expect("connected");
        let script =
            vec![call_turn(&[("open", json!({}))]), text_turn("The ticket could not be opened.")];
        let (agent, _) = scripted_agent(&connection.tools, script, "cf-", "helpdesk", 2);
        let run = events(agent.run("Open a ticket.", RunOptions::default()).expect("a run"));
        connection.close();

        let results: Vec<_> = run
            .iter()
            .filter_map(|event| match event {
                AgentEvent::ToolResult { result } => Some(json!([result.kind, result.output])),
                _ => None,
            })
            .collect();
        assert_eq!(results.len(), 1, "{status}");
        assert_eq!(results[0][0], json!("error"), "{status}");
        assert_eq!(results[0][1]["code"], json!("tool_failed"), "{status}");
        let message = results[0][1]["message"].as_str().unwrap_or_default();
        assert!(message.contains(&format!("HTTP {status}, a redirect lugos does not follow")));
        let finished = run.last().expect("an event");
        assert!(
            matches!(finished, AgentEvent::RunFinished { stop_reason: StopReason::End, .. }),
            "{finished:?}"
        );
        let calls: Vec<_> = sent(&server)
            .into_iter()
            .filter(|(_, method, _)| method.as_deref() == Some("tools/call"))
            .collect();
        let expected =
            (URL.to_owned(), Some("tools/call".to_owned()), Some("Bearer secret".to_owned()));
        assert_eq!(calls, [expected], "{status}");
        assert!(sent(&server).iter().all(|(url, _, _)| url == URL));
    }
}
