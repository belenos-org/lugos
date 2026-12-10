// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The core writes JSON text as the reference's `JSON.stringify` does where the reference writes
//! it: the byte length that bounds a request's input tokens, and a stored output placed in a
//! conversation's history. The expected values were computed by the reference's
//! `requestByteLength` and `JSON.stringify` in its runtime (Bun), not by the code under test.

mod support;

use futures::executor::block_on;
use lugos_core::{
    Budget, Conversation, ConversationExchange, ConversationStore, Message, ModelRequest,
    RunOptions, ToolPart, ToolResult, ToolResultKind, define_agent, request_byte_length,
};
use serde_json::json;
use std::sync::Arc;
use support::conversation_store::conversation_store;
use support::{ScriptedModel, settings, text};

#[test]
fn request_byte_length_counts_the_reference_text_of_numbers() {
    let output = json!({ "n": 1.0, "big": 1e16, "small": 1e-7, "i": 1_u64 << 60 });
    let result = ToolResult {
        call_id: "c1".into(),
        name: "f".into(),
        kind: ToolResultKind::Value,
        output,
        content: None,
    };
    let mut request = ModelRequest::default();
    request.messages = vec![Message::Tool { content: vec![ToolPart::ToolResult(result)] }].into();
    assert_eq!(request_byte_length(&request), 247);
}

#[test]
fn a_stored_output_is_its_json_stringify_text_in_the_history() {
    let store = Arc::new(conversation_store());
    let output = json!({ "a": [{ "1": 0, "0": 1.0 }], "b": 1e16, "10": 2, "2": 3 });
    let exchange = ConversationExchange { run_id: "r0".into(), input: "Q0".into(), output };
    store.exchanges.lock().expect("unpoisoned").insert("c1".to_owned(), vec![exchange]);
    let model = Arc::new(ScriptedModel::new(vec![text(&["O1"])]));
    let agent =
        define_agent(model.clone(), Budget::new(1), settings::<()>("chat")).expect("a valid agent");
    let mut options = RunOptions::default();
    let held: Arc<dyn ConversationStore> = store;
    options.conversation = Some(Conversation::new(held, Some("c1".to_owned())));
    block_on(agent.run("Q1", options).expect("the run starts").result());
    let answer = r#"{"2":3,"10":2,"a":[{"0":1,"1":0}],"b":10000000000000000}"#;
    assert_eq!(
        json!(model.sent()[0].messages[1]),
        json!({ "role": "assistant", "content": [{ "type": "text", "text": answer }] })
    );
}
