// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP8: the tools `connect_mcp` lists, and what a run's tool calls do with them. Trust,
//! `effects`, `include`, `prefix`, names and pagination (ADR 0010, sections 2 and 3): a hint
//! relaxes a safeguard only when the server is trusted, `effects` wins, names are never rewritten;
//! a page repeating the previous one ends the listing, which stops after 64 pages as the official
//! SDK's walk does.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, Effect, RunOptions, Tool};
use lugos_mcp::{McpConnection, McpError, McpOptions, McpToolInfo, connect_mcp};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    McpServer, Recorded, agent, call_turn, events, json_response, text_result, text_turn, tool,
};

const URL: &str = "http://catalogue.test/mcp";

/// A server listing four tools in two pages: two read-only, one dotted, one bare.
fn catalogue() -> Arc<McpServer> {
    let read_only = json!({ "annotations": { "readOnlyHint": true } });
    let listed = vec![
        tool("lookup", Some("Looks up an item."), read_only.clone()),
        tool("count", Some("Counts items."), read_only),
        tool("a.b", Some("A name lugos refuses."), json!({})),
        tool("restock", Some("Restocks an item."), json!({})),
    ];
    let server = McpServer::new("catalogue", listed)
        .answering(|name, _, _| Some(Ok(text_result(&format!("{name} done")))))
        .paged(2);
    Arc::new(server)
}

fn connect(
    server: Arc<McpServer>,
    adjust: impl FnOnce(&mut McpOptions),
) -> Result<McpConnection, McpError> {
    let mut options = McpOptions::new(URL, server);
    adjust(&mut options);
    block_on(connect_mcp(options))
}

fn not_dotted(options: &mut McpOptions) {
    options.include = Some(Arc::new(|info: &McpToolInfo| info.name != "a.b"));
}

fn named(tools: &[Arc<dyn Tool>]) -> Vec<(String, Effect)> {
    tools.iter().map(|tool| (tool.spec().name, tool.effect())).collect()
}

/// FR-RPP8: given listed MCP tools: one with readOnlyHint from a trusted server, the same
/// untrusted, one with effects naming it, one dropped by include; a prefix; two names that collide
/// after the prefix; a tools/list answer in two pages; a server repeating its last page; 65 pages,
/// when connect_mcp lists them and a run's tool calls run, then the trusted hint gives Read,
/// effects overrides whatever the trust; the untrusted hint stays External and its tool call
/// reaches approval; the dropped tool is absent; every name carries the prefix and is never
/// rewritten; the collision is config_invalid; both pages are listed once; the repeat ends the
/// walk; the 65th page fails with the reference's listMaxPages text
#[test]
fn fr_rpp8_the_listed_tools() {
    // A trusted server's readOnlyHint gives Read; both pages listed, once each.
    let server = catalogue();
    let trusted = connect(server.clone(), |options| {
        not_dotted(options);
        options.trust = Some(Arc::new(|_: &McpToolInfo| true));
        options.prefix = "shop_".to_owned();
    })
    .expect("connected");
    assert_eq!(
        named(&trusted.tools),
        [
            ("shop_lookup".to_owned(), Effect::Read),
            ("shop_count".to_owned(), Effect::Read),
            ("shop_restock".to_owned(), Effect::External)
        ]
    );
    assert_eq!(server.calls("tools/list").len(), 2);
    let (shop, _) =
        agent(&trusted.tools, vec![call_turn(&[("shop_lookup", json!({}))]), text_turn("Ok.")]);
    let outputs = support::outputs(shop.run("Go.", RunOptions::default()).expect("a run"));
    assert_eq!(outputs, [json!([{ "type": "text", "text": "lookup done" }])]);
    // The server's name, never the prefixed one, goes out.
    let sent: Vec<Value> =
        server.calls("tools/call").iter().map(|call| call.params()["name"].clone()).collect();
    assert_eq!(sent, [json!("lookup")]);

    // Untrusted, the hint stays External, and under the caller's policy its tool call waits for
    // approval, nothing sent.
    let server = catalogue();
    let untrusted = connect(server.clone(), |options| {
        not_dotted(options);
        options.needs_approval = Some(Arc::new(|_: &McpToolInfo| {
            Arc::new(|_: &Value, _: &lugos_core::ToolContext| true)
        }));
    })
    .expect("connected");
    assert_eq!(
        untrusted.tools.iter().map(|tool| tool.effect()).collect::<Vec<_>>(),
        [Effect::External; 3]
    );
    let (shop, _) =
        agent(&untrusted.tools, vec![call_turn(&[("lookup", json!({}))]), text_turn("Ok.")]);
    let effects: Vec<Option<Effect>> =
        events(shop.run("Go.", RunOptions::default()).expect("a run"))
            .into_iter()
            .filter_map(|event| match event {
                AgentEvent::Interrupt { request, .. } => Some(request.effect),
                _ => None,
            })
            .collect();
    assert_eq!(effects, [Some(Effect::External)]);
    assert!(server.calls("tools/call").is_empty());

    // effects overrides whatever the trust.
    for trust in [true, false] {
        let pinned = connect(catalogue(), |options| {
            not_dotted(options);
            options.trust = Some(Arc::new(move |_: &McpToolInfo| trust));
            options.effects =
                [("lookup".to_owned(), Effect::Write), ("restock".to_owned(), Effect::Read)].into();
        })
        .expect("connected");
        let count = if trust { Effect::Read } else { Effect::External };
        assert_eq!(
            named(&pinned.tools),
            [
                ("lookup".to_owned(), Effect::Write),
                ("count".to_owned(), count),
                ("restock".to_owned(), Effect::Read)
            ]
        );
    }

    // The dropped tool is absent and its name unchecked; without include it is refused.
    assert!(!named(&untrusted.tools).iter().any(|(name, _)| name == "a.b"));
    let error = connect(catalogue(), |_| {}).err().expect("refused");
    assert_eq!(error.code(), "config_invalid");
    assert!(error.message().contains("\"a.b\""), "{error}");

    // Two names that collide after the prefix: refused, not renamed.
    let twice = Arc::new(
        McpServer::new(
            "twice",
            vec![
                tool("stock", None, json!({})),
                tool("other", None, json!({})),
                tool("stock", None, json!({})),
            ],
        )
        .paged(2),
    );
    let error =
        connect(twice, |options| options.prefix = "shop_".to_owned()).err().expect("refused");
    assert_eq!(
        (error.code(), error.message()),
        ("config_invalid", "MCP tool \"shop_stock\" is listed twice")
    );

    // A page that repeats the previous page's cursor and tools ends the listing.
    let repeating =
        Arc::new(McpServer::new("repeating", vec![]).with_wire(|recorded: &Recorded, index| {
            (recorded.method() == Some("tools/list")).then(|| {
                let name =
                    if recorded.params().contains_key("cursor") { "second" } else { "first" };
                let mut result =
                    json!({ "resultType": "complete", "tools": [tool(name, None, json!({}))] });
                if index < 100 {
                    result["nextCursor"] = json!("c");
                }
                json_response(
                    &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "result": result }),
                    200,
                )
            })
        }));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let saw = Arc::clone(&seen);
    connect(repeating.clone(), move |options| {
        options.include = Some(Arc::new(move |info: &McpToolInfo| {
            saw.lock().expect("unpoisoned").push(info.name.clone());
            false
        }));
    })
    .expect("connected");
    assert_eq!(*seen.lock().expect("unpoisoned"), ["first", "second"]);
    assert_eq!(repeating.calls("tools/list").len(), 3);

    // 64 pages are listed; a 64th page that still has a cursor fails, and no 65th is asked.
    let pages = |count: usize| {
        (0..count).map(|index| tool(&format!("t{index}"), None, json!({}))).collect::<Vec<_>>()
    };
    let full =
        connect(Arc::new(McpServer::new("full", pages(64)).paged(1)), |_| {}).expect("connected");
    assert_eq!(full.tools.len(), 64);
    let endless = Arc::new(McpServer::new("endless", pages(65)).paged(1));
    let error = connect(endless.clone(), |_| {}).err().expect("refused");
    assert_eq!(
        (error.code(), error.message()),
        (
            "mcp_unavailable",
            "MCP server http://catalogue.test/mcp: tools/list: exceeded listMaxPages (64); server pagination did not terminate"
        )
    );
    assert_eq!(endless.calls("tools/list").len(), 64);
}
