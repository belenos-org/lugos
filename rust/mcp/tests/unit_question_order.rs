// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The order of a server's questions after M22's independent judgment (M22 T9, finding N3): the
//! reference asks them in `Object.keys(inputRequests).sort()` order, which compares UTF-16 code
//! units, so a key outside the Basic Multilingual Plane (`😀`, U+1F600, `\u{d83d}\u{de00}`) comes
//! before a key above the surrogates (`｡`, U+FF61), where UTF-8 byte order puts it after.

mod support;

use futures::executor::block_on;
use lugos_core::{ToolContext, ToolOutput};
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{McpServer, Retry, form, input_required, tool, yes_no};

/// FR-RPP11: given a server whose input_required result asks two questions keyed ｡ and 😀, when the
/// tool call returns its ask, then it asks the 😀 question first and carries both in the
/// reference's sorted order
#[test]
fn fr_rpp11_questions_in_utf16_order() {
    let asking = |_: &str, _: &Map<String, Value>, _: &Retry| {
        let questions = json!({ "｡": form("Second?", yes_no()), "😀": form("First?", yes_no()) });
        Some(Ok(input_required(Some(questions), None)))
    };
    let server =
        Arc::new(McpServer::new("asker", vec![tool("ask", None, json!({}))]).answering(asking));
    let options = McpOptions::<()>::new("http://ask.test/mcp", server);
    let connection = block_on(connect_mcp(options)).expect("connected");
    let ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    let output = block_on(connection.tools[0].execute(json!({}), ctx)).expect("an output");
    let ToolOutput::Elicitation(ask) = output else { panic!("an ask, not {output:?}") };
    assert_eq!(ask.elicitation.message, "First?");
    let carry = ask.carry.expect("a carry");
    let keys: Vec<&str> = carry["pending"]
        .as_array()
        .expect("pending")
        .iter()
        .filter_map(|q| q["key"].as_str())
        .collect();
    assert_eq!(keys, ["😀", "｡"]);
}
