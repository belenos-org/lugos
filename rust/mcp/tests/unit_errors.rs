// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP12: `McpError` carries the reference's codes, names and messages (D-1), and no error text
//! holds a value the caller's `headers` returned, which may carry a credential (ADR 0027, section
//! 3). The MCP client refuses no header the caller sets (`headers` overrides its own), so the
//! planted bearer token rides on a 3xx, a JSON-RPC error and a transport `Err`.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use lugos_mcp::{McpError, McpOptions, connect_mcp};
use serde_json::json;
use std::sync::Arc;
use support::{McpServer, Recorded, call_once, json_response, response, tool};

const URL: &str = "http://tools.test/mcp";
const TOKEN: &str = "planted-7f3c9e1d";

fn connect(
    transport: Arc<dyn HttpTransport>,
    adjust: impl FnOnce(&mut McpOptions),
) -> Result<lugos_mcp::McpConnection, McpError> {
    let mut options = McpOptions::new(URL, transport);
    options.headers =
        Some(Arc::new(|| vec![("Authorization".to_owned(), format!("Bearer {TOKEN}"))]));
    adjust(&mut options);
    block_on(connect_mcp(options))
}

/// Every text of an error: its code, name, message, `Display` and `Debug`.
fn texts(error: &McpError) -> String {
    format!("{} {} {} {error} {error:?}", error.code(), error.name(), error.message())
}

/// A transport whose every request fails, naming nothing of the request.
struct Unreachable;

impl HttpTransport for Unreachable {
    fn send(&self, _: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        future::ready(Err::<HttpResponse, BoxError>("connection refused".into())).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// FR-RPP12: given McpError for each failure of FR-RPP7, and a headers() returning Authorization:
/// Bearer <planted token> during a 3xx, a JSON-RPC error and a transport Err, when their code(),
/// name(), Display and Debug and the failed tool results are read, then the codes are the
/// reference's strings, the names LugosError or LugosConfigError, the messages lugos writes
/// identical to the reference's (D-1), and the planted token appears in no Display, Debug or
/// tool-failure text
#[test]
fn fr_rpp12_errors_and_the_planted_token() {
    // A transport Err.
    let error = connect(Arc::new(Unreachable), |_| {}).err();
    assert_eq!(
        error.as_ref().map(|error| (error.code(), error.name())),
        Some(("mcp_unavailable", "LugosError"))
    );
    let error = error.expect("refused");
    assert_eq!(
        error.to_string(),
        format!(
            "mcp_unavailable: MCP server {URL}: Version negotiation probe failed: connection refused"
        )
    );
    assert!(!texts(&error).contains(TOKEN));

    // A 3xx at connection, and a JSON-RPC error at connection.
    let moved = Arc::new(McpServer::new("moved", vec![]).with_wire(|_: &Recorded, _| {
        Some(response(307, &[("location", "http://elsewhere.test/mcp")], ""))
    }));
    let error = connect(moved.clone(), |_| {}).err().expect("refused");
    assert_eq!(
        error.message(),
        format!(
            "MCP server {URL}: the MCP server answered HTTP 307, a redirect lugos does not follow"
        )
    );
    assert!(!texts(&error).contains(TOKEN));
    assert_eq!(moved.requests()[0].header("authorization"), Some(format!("Bearer {TOKEN}")));
    let refusing =
        Arc::new(McpServer::new("refusing", vec![]).with_wire(|recorded: &Recorded, _| {
            let error = json!({ "code": -32600, "message": "unauthorized" });
            Some(json_response(
                &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "error": error }),
                401,
            ))
        }));
    let error = connect(refusing, |_| {}).err().expect("refused");
    assert_eq!(error.message(), format!("MCP server {URL}: unauthorized"));
    assert!(!texts(&error).contains(TOKEN));

    // A 3xx and a JSON-RPC error during a tool call: failed tool results.
    let later = Arc::new(McpServer::new("later", vec![tool("echo", None, json!({}))]).with_wire(
        |recorded: &Recorded, _| {
            (recorded.method() == Some("tools/call"))
                .then(|| response(302, &[("location", "http://elsewhere.test/")], ""))
        },
    ));
    let connection = connect(later, |_| {}).expect("connected");
    let failed = call_once(&connection.tools, "echo", json!({}));
    assert_eq!(
        failed,
        [
            json!({ "code": "tool_failed", "message": "the MCP server answered HTTP 302, a redirect lugos does not follow" })
        ]
    );
    let broken = Arc::new(
        McpServer::new("broken", vec![tool("echo", None, json!({}))])
            .answering(|_, _, _| Some(Err("down".to_owned()))),
    );
    let connection = connect(broken, |_| {}).expect("connected");
    let failed = call_once(&connection.tools, "echo", json!({}));
    assert_eq!(failed, [json!({ "code": "tool_failed", "message": "down" })]);
    assert!(!failed[0].to_string().contains(TOKEN));

    // config_invalid: the options and the URL, with the reference's texts.
    let error =
        connect(Arc::new(Unreachable), |options| options.max_rounds = 0).err().expect("refused");
    assert_eq!((error.code(), error.name()), ("config_invalid", "LugosConfigError"));
    assert_eq!(error.to_string(), "config_invalid: maxRounds must be a positive integer, not 0");
    let error =
        connect(Arc::new(Unreachable), |options| options.url = "mcp.example/mcp".to_owned())
            .err()
            .expect("refused");
    assert_eq!(
        (error.code(), error.message()),
        ("config_invalid", "the MCP server URL mcp.example/mcp is invalid")
    );
    assert_eq!(
        format!("{error:?}"),
        "McpError { code: \"config_invalid\", message: \"the MCP server URL mcp.example/mcp is invalid\" }"
    );
}
