// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A chat request body is the reference's `JSON.stringify` text: a tool output that is not a
//! string is sent as that text, and every number of the body is written as ECMAScript writes it.
//! The expected text was written by `JSON.stringify` in the reference's runtime (Bun), not by the
//! code under test; a `serde_json::Value` holds its keys sorted (divergence D-9), so the object
//! was given to `JSON.stringify` with its keys in that order.

mod support;

use lugos_core::ModelRequest;
use serde_json::json;
use std::sync::Arc;
use support::{Scripted, body_of, parts, provider_with, reply};

const CHAT_STREAM: &str = concat!(
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Done.\"},\"finish_reason\":null}]}\n\n",
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
    "data: [DONE]\n\n",
);

#[test]
fn a_tool_output_and_the_body_numbers_are_the_reference_text() {
    let transport = Scripted::new(vec![reply(200, &[], CHAT_STREAM)]);
    let chat = provider_with(Arc::new(transport.clone()), |_| {})
        .chat("m", Default::default())
        .expect("a model");
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(json!([
        { "role": "user", "content": [{ "type": "text", "text": "q" }] },
        { "role": "assistant", "content": [
            { "type": "tool-call", "callId": "c1", "name": "f", "input": "{}" }
        ] },
        { "role": "tool", "content": [{
            "type": "tool-result", "callId": "c1", "name": "f", "kind": "value",
            "output": { "10": 1e16, "2": 1e-7, "i": 1_u64 << 60, "n": 1.0 }
        }] }
    ]))
    .expect("messages");
    request.temperature = Some(1.0);
    parts(chat.as_ref(), request);

    let sent = transport.requests();
    let text = String::from_utf8(sent[0].body.clone()).expect("a UTF-8 body");
    assert_eq!(
        body_of(&sent[0])["messages"][2]["content"],
        json!(r#"{"2":1e-7,"10":10000000000000000,"i":1152921504606847000,"n":1}"#)
    );
    assert!(
        text.contains(r#""temperature":1,"#) || text.ends_with(r#""temperature":1}"#),
        "{text}"
    );
}
