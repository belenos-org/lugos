// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/connect-to-a-server.test.ts
//!
//! Task: connect to an MCP server and give its tools to an agent. The README's example runs the
//! shortest program; this file shows what the connection gives and what it refuses. The server is
//! written by hand in process (`support::McpServer`); an application passes its own transport, such
//! as `lugos-provider-http`'s `UreqTransport`, and a real URL.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{
    AgentEvent, BoxError, HttpRequest, HttpResponse, HttpTransport, RunOptions, Tool, ToolContext,
};
use lugos_mcp::{
    ApprovalFn, HeadersFn, InfoFn, McpConnection, McpError, McpOptions, McpToolInfo, MetaFn,
    NeedsApproval, connect_mcp,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{
    McpServer, Recorded, agent, call_turn, events, json_response, text_result, text_turn, tool,
};

/// The tool results of a run's events, as `[name, kind, output]`.
fn results(events: &[AgentEvent]) -> Vec<Value> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => {
                Some(json!([result.name, result.kind, result.output]))
            }
            _ => None,
        })
        .collect()
}

/// FR-MCP1: given a server listing three tools over two pages, one with an outputSchema, when
/// connectMcp connects with headers and a prefix and a run calls it, then tools are prefixed with
/// the server’s descriptions and inputSchemas, the model gets the structuredContent as is, and
/// requests carry headers
#[test]
fn fr_mcp1_connect_to_a_server() {
    let listed = vec![
        tool(
            "search",
            Some("Searches the catalogue."),
            json!({ "inputSchema": { "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] } }),
        ),
        tool(
            "total",
            Some("Sums an order."),
            json!({
                "inputSchema": { "type": "object", "properties": { "order": { "type": "string" } } },
                "outputSchema": { "type": "object", "properties": { "total": { "type": "number" } } },
            }),
        ),
        // No description: lugos invents none.
        tool("ping", None, json!({ "inputSchema": { "type": "object" } })),
    ];
    // An answer whose structuredContent does not match total's outputSchema, written on the wire.
    let mismatch = json!({ "total": "not a number", "extra": true });
    let answer = mismatch.clone();
    let wire = move |recorded: &Recorded, _: usize| {
        (recorded.method() == Some("tools/call")).then(|| {
            let result =
                json!({ "resultType": "complete", "content": [], "structuredContent": answer });
            json_response(
                &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "result": result }),
                200,
            )
        })
    };
    let server = Arc::new(McpServer::new("catalogue", listed.clone()).paged(2).with_wire(wire));

    let reads = Arc::new(AtomicUsize::new(0));
    let counter = reads.clone();
    // Read at each request: a rotated token is used without reconnecting.
    let headers: HeadersFn = Arc::new(move || {
        let read = counter.fetch_add(1, Ordering::SeqCst) + 1;
        vec![("authorization".to_owned(), format!("Bearer token-{read}"))]
    });
    let mut options = McpOptions::new("http://catalogue.test/mcp", server.clone());
    options.headers = Some(headers);
    options.prefix = "s_".to_owned();
    let connection: McpConnection = block_on(connect_mcp(options)).expect("connected");

    let specs: Vec<_> = connection.tools.iter().map(|tool| tool.spec()).collect();
    let named: Vec<(&str, &str)> =
        specs.iter().map(|spec| (spec.name.as_str(), spec.description.as_str())).collect();
    assert_eq!(
        named,
        [("s_search", "Searches the catalogue."), ("s_total", "Sums an order."), ("s_ping", "")]
    );
    let schemas: Vec<Value> =
        specs.iter().map(|spec| Value::Object(spec.input_schema.clone())).collect();
    assert_eq!(schemas, listed.iter().map(|tool| tool["inputSchema"].clone()).collect::<Vec<_>>());
    // The server validates the arguments: lugos adds no validation of its own.
    assert!(
        connection
            .tools
            .iter()
            .all(|tool| tool.validate(json!({ "any": 1 })) == Ok(json!({ "any": 1 })))
    );
    let methods: Vec<Option<String>> =
        server.requests().iter().map(|recorded| recorded.method().map(str::to_owned)).collect();
    assert_eq!(
        methods,
        [
            Some("server/discover".to_owned()),
            Some("tools/list".to_owned()),
            Some("tools/list".to_owned())
        ]
    );

    let (cashier, _) = agent(
        &connection.tools,
        vec![call_turn(&[("s_total", json!({ "order": "o-1" }))]), text_turn("Done.")],
    );
    let seen =
        events(cashier.run("What is the total of o-1?", RunOptions::default()).expect("a run"));
    connection.close();

    assert_eq!(results(&seen), [json!(["s_total", "value", mismatch])]);
    let sent = server.requests();
    assert_eq!(server.calls("tools/call").len(), 1);
    assert_eq!(reads.load(Ordering::SeqCst), sent.len());
    let tokens: Vec<Option<String>> =
        sent.iter().map(|recorded| recorded.header("authorization")).collect();
    assert_eq!(
        tokens,
        (1..=sent.len()).map(|index| Some(format!("Bearer token-{index}"))).collect::<Vec<_>>()
    );
}

/// given an IdGen and the url given as a URL object, when two connections are made, then every
/// request goes to that URL and each connection tags every JSON-RPC request id with its own
/// lugos-<id>: prefix
#[test]
fn every_connection_tags_its_ids() {
    // Rust has no URL type in std: the URL is a `String` (or a `&str`), sent as the caller wrote it.
    let server =
        Arc::new(McpServer::new("clock", vec![tool("now", Some("Tells the time."), json!({}))]));
    // sequential_ids (from lugos-testing) makes the prefixes predictable in tests.
    let ids = Arc::new(sequential_ids("conn-"));
    for _ in 0..2 {
        let mut options =
            McpOptions::<()>::new(String::from("http://clock.test/mcp"), server.clone());
        options.ids = ids.clone();
        let connection = block_on(connect_mcp(options)).expect("connected");
        connection.close();
    }
    let requests = server.requests();
    assert!(requests.iter().all(|recorded| recorded.request.url == "http://clock.test/mcp"));
    let ids: Vec<String> = requests
        .iter()
        .filter_map(|recorded| recorded.body["id"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(ids.len(), requests.len());
    assert!(ids.len() > 2);
    assert!(
        ids.iter().all(|id| id.starts_with("lugos-conn-1:") || id.starts_with("lugos-conn-2:")),
        "{ids:?}"
    );
    assert!(ids.iter().any(|id| id.starts_with("lugos-conn-1:")));
    assert!(ids.iter().any(|id| id.starts_with("lugos-conn-2:")));
}

/// given a closed connection, when a run calls one of its tools, then the model receives a
/// tool_failed error and nothing is sent to the server
#[test]
fn a_closed_connection_sends_nothing() {
    let server = Arc::new(
        McpServer::new("clock", vec![tool("now", Some("Tells the time."), json!({}))])
            .answering(|_, _, _| Some(Ok(text_result("noon")))),
    );
    let connection =
        block_on(connect_mcp(McpOptions::<()>::new("http://clock.test/mcp", server.clone())))
            .expect("connected");
    // close() ends the connection: close each connection once its runs are over.
    connection.close();
    let after_close = server.requests().len();

    let (late, _) = agent(
        &connection.tools,
        vec![call_turn(&[("now", json!({}))]), text_turn("The server is gone.")],
    );
    let seen = events(late.run("What time is it?", RunOptions::default()).expect("a run"));
    let results = results(&seen);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0][1], "error");
    assert_eq!(results[0][2]["code"], "tool_failed");
    assert!(results[0][2]["message"].is_string());
    assert_eq!(server.requests().len(), after_close);
}

/// A transport that counts its requests and answers 500.
#[derive(Default)]
struct Counting(Mutex<usize>);

impl HttpTransport for Counting {
    fn send(&self, _: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        *self.0.lock().expect("unpoisoned") += 1;
        future::ready(Ok(support::response(500, &[], ""))).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// given options lugos cannot use (maxRounds 0, negative or fractional, a URL that does not
/// parse), when connectMcp is called, then it rejects with LugosConfigError and sends nothing
#[test]
fn unusable_options_are_refused() {
    // `max_rounds` is a `u32`: a negative or fractional count, or NaN, does not compile; 0 does.
    let transport = Arc::new(Counting::default());
    let mut options = McpOptions::<()>::new("http://tools.test/mcp", transport.clone());
    options.max_rounds = 0;
    let refused: Vec<McpError> = [
        block_on(connect_mcp(options)).err(),
        block_on(connect_mcp(McpOptions::<()>::new("not a url", transport.clone()))).err(),
    ]
    .into_iter()
    .flatten()
    .collect();
    assert_eq!(refused.len(), 2);
    assert!(
        refused
            .iter()
            .all(|error| (error.code(), error.name()) == ("config_invalid", "LugosConfigError"))
    );
    assert_eq!(*transport.0.lock().expect("unpoisoned"), 0);
}

/// Compiles only when `future` gives what `connect_mcp` promises.
fn gives_a_connection<F: Future<Output = Result<McpConnection, McpError>>>(future: F) -> F {
    future
}

/// given the types of @lugos/mcp, when an application writes its options, then fetch and url are
/// required and the connection holds plain core Tools
#[test]
fn the_types_an_application_writes() {
    // There is no default transport and no default server: `McpOptions::new` takes both, and the
    // struct is `#[non_exhaustive]`, so no other way builds it.
    let transport: Arc<dyn HttpTransport> = Arc::new(Counting::default());
    let mut options: McpOptions = McpOptions::new("http://tools.test/mcp", transport);
    let include: InfoFn = Arc::new(|info: &McpToolInfo| !info.name.starts_with("admin_"));
    let trust: InfoFn = Arc::new(|info: &McpToolInfo| info.annotations.is_empty());
    let approval: ApprovalFn<()> = Arc::new(|_: &McpToolInfo| -> NeedsApproval<()> {
        Arc::new(|input: &Value, _: &ToolContext| input.get("force").is_some())
    });
    let meta: MetaFn<()> =
        Arc::new(|ctx: &ToolContext| vec![("example.com/call".to_owned(), ctx.call_id.clone())]);
    options.include = Some(include);
    options.trust = Some(trust);
    options.needs_approval = Some(approval);
    options.meta = Some(meta);
    // The connection holds plain core tools.
    let connected = gives_a_connection(connect_mcp(options));
    let tools: fn(&McpConnection) -> &Vec<Arc<dyn Tool>> = |connection| &connection.tools;
    let refused = block_on(connected).err().expect("the server answers 500");
    assert_eq!(refused.code(), "mcp_unavailable");
    let _ = tools;
}
