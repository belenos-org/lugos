// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/read-a-streamed-chat-reply.test.ts
//!
//! User task: read what a chat model call yields, to drive a model without an agent or to know
//! what the agent sees. Text deltas come as they arrive; tool calls, assembled from their
//! fragments, and the `finish` part come at the end.

mod support;

use lugos_core::{ModelPort, ModelStreamPart};
use lugos_provider_http::{ProviderError, ProviderErrorCode};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Scripted, ask, chunked, json_parts, parts, provider_error, provider_with, reply};

/// A chat model whose endpoint streams `body`, a server-sent event stream, as it is.
fn model_streaming(body: &str) -> Arc<dyn ModelPort> {
    model_over(Scripted::new(vec![reply(200, &[("content-type", "text/event-stream")], body)]))
}

fn model_over(transport: Scripted) -> Arc<dyn ModelPort> {
    provider_with(Arc::new(transport), |config| {
        config.base_url = "https://inference.example.com/v1".to_owned();
    })
    .chat("m", Default::default())
    .expect("a chat model")
}

fn event(value: &Value) -> String {
    format!("data: {value}\n\n")
}

fn choice(delta: Value, finish_reason: Option<&str>) -> Value {
    json!({ "choices": [{ "index": 0, "delta": delta, "finish_reason": finish_reason }] })
}

/// `value` with the field `usage` set.
fn with_usage(mut value: Value, usage: Value) -> Value {
    value["usage"] = usage;
    value
}

const DONE: &str = "data: [DONE]\n\n";

fn read(model: &Arc<dyn ModelPort>) -> Vec<ModelStreamPart> {
    parts(model.as_ref(), ask("Hello?"))
}

/// given text deltas, an empty delta and usage reported in each chunk, or in a final chunk with
/// no choices after the finish reason as stream_options.include_usage asks, when the reply is
/// read, then the text comes out as it arrives and the finish part carries the last usage
/// reported
#[test]
fn text_and_last_usage() {
    let body = [
        event(&with_usage(
            choice(json!({ "content": "Hel" }), None),
            json!({ "prompt_tokens": 9, "completion_tokens": 1 }),
        )),
        event(&with_usage(choice(json!({ "content": "" }), None), Value::Null)),
        event(&with_usage(
            choice(json!({ "content": "lo." }), None),
            json!({ "prompt_tokens": 9, "completion_tokens": 2 }),
        )),
        event(&with_usage(
            choice(json!({}), Some("stop")),
            json!({ "prompt_tokens": 9, "completion_tokens": 3 }),
        )),
        DONE.to_owned(),
    ]
    .concat();
    assert_eq!(
        json_parts(&read(&model_streaming(&body))),
        vec![
            json!({ "type": "text-delta", "delta": "Hel" }),
            json!({ "type": "text-delta", "delta": "lo." }),
            json!({
                "type": "finish",
                "finishReason": { "unified": "stop", "raw": "stop" },
                "usage": { "inputTokens": 9, "outputTokens": 3 },
            }),
        ]
    );

    // Usage in a final chunk with no choices, after the finish reason: that chunk is read.
    let body = [
        event(&choice(json!({ "content": "Hello." }), None)),
        event(&with_usage(choice(json!({}), Some("stop")), Value::Null)),
        event(&json!({ "choices": [], "usage": { "prompt_tokens": 12, "completion_tokens": 2 } })),
        DONE.to_owned(),
    ]
    .concat();
    assert_eq!(
        json_parts(&read(&model_streaming(&body))),
        vec![
            json!({ "type": "text-delta", "delta": "Hello." }),
            json!({
                "type": "finish",
                "finishReason": { "unified": "stop", "raw": "stop" },
                "usage": { "inputTokens": 12, "outputTokens": 2 },
            }),
        ]
    );
}

/// given a body that arrives in network chunks splitting an event mid-line and an accented
/// character in two, when the reply is read, then the text delta comes out intact
#[test]
fn chunks_split_inside_a_character() {
    let text = [
        event(&choice(json!({ "content": "Café prêt." }), None)),
        event(&choice(json!({}), Some("stop"))),
        DONE.to_owned(),
    ]
    .concat();
    let bytes = text.as_bytes();
    let split = bytes.iter().position(|byte| *byte == 0xc3).expect("an accent") + 1;
    let model = model_over(Scripted::new(vec![chunked(200, &[&bytes[..split], &bytes[split..]])]));

    let read = json_parts(&read(&model));

    assert_eq!(read.first(), Some(&json!({ "type": "text-delta", "delta": "Café prêt." })));
}

/// given two tool calls in parallel whose fragments are keyed by index, when the reply is read,
/// then two complete tool-call parts come out, in index order, before finish
#[test]
fn parallel_tool_calls_by_index() {
    let call = |index: u64, fragment: Value| {
        let mut fragment = fragment;
        fragment["index"] = json!(index);
        event(&choice(json!({ "tool_calls": [fragment] }), None))
    };
    let body = [
        // The second tool call's first fragment arrives before the first one's.
        call(
            1,
            json!({ "id": "c2", "type": "function", "function": { "name": "time", "arguments": "{\"tz\"" } }),
        ),
        call(
            0,
            json!({ "id": "c1", "type": "function", "function": { "name": "weather", "arguments": "" } }),
        ),
        call(0, json!({ "function": { "arguments": "{\"city\":" } })),
        call(1, json!({ "function": { "arguments": ":\"CET\"}" } })),
        call(0, json!({ "function": { "arguments": "\"Paris\"}" } })),
        event(&choice(json!({}), Some("tool_calls"))),
        DONE.to_owned(),
    ]
    .concat();
    assert_eq!(
        json_parts(&read(&model_streaming(&body))),
        vec![
            json!({ "type": "tool-call", "callId": "c1", "name": "weather", "input": "{\"city\":\"Paris\"}" }),
            json!({ "type": "tool-call", "callId": "c2", "name": "time", "input": "{\"tz\":\"CET\"}" }),
            json!({ "type": "finish", "finishReason": { "unified": "tool-calls", "raw": "tool_calls" } }),
        ]
    );
}

/// given a server that sends tool-call fragments without index, when the reply is read, then each
/// new id starts a new tool call and a fragment without id continues the last one
#[test]
fn fragments_without_index() {
    let calls = |fragments: Value| event(&choice(json!({ "tool_calls": fragments }), None));
    let body = [
        calls(json!([{ "id": "a", "function": { "name": "f", "arguments": "{\"q\":1}" } }])),
        calls(json!([{ "id": "b", "function": { "name": "g", "arguments": "{\"q\":" } }])),
        calls(json!([{ "function": { "arguments": "2}" } }])),
        calls(json!([
            { "id": "c", "function": { "name": "h", "arguments": "{}" } },
            { "id": "d", "function": { "name": "k", "arguments": "[" } },
            { "function": { "arguments": "]" } },
        ])),
        event(&choice(json!({}), Some("tool_calls"))),
        DONE.to_owned(),
    ]
    .concat();
    let calls: Vec<Value> = json_parts(&read(&model_streaming(&body)))
        .into_iter()
        .filter(|part| part["type"] == "tool-call")
        .collect();
    assert_eq!(
        calls,
        vec![
            json!({ "type": "tool-call", "callId": "a", "name": "f", "input": "{\"q\":1}" }),
            json!({ "type": "tool-call", "callId": "b", "name": "g", "input": "{\"q\":2}" }),
            json!({ "type": "tool-call", "callId": "c", "name": "h", "input": "{}" }),
            json!({ "type": "tool-call", "callId": "d", "name": "k", "input": "[]" }),
        ]
    );
}

/// given each finish_reason a server sends, when the reply is read, then finish holds the unified
/// reason and the raw one
#[test]
fn each_finish_reason() {
    let cases = [
        ("stop", "stop"),
        ("length", "length"),
        ("content_filter", "content-filter"),
        ("tool_calls", "tool-calls"),
        ("function_call", "tool-calls"),
        ("error", "error"),
        ("eos", "other"),
    ];
    for (raw, unified) in cases {
        let body = event(&choice(json!({}), Some(raw))) + DONE;
        assert_eq!(
            json_parts(&read(&model_streaming(&body))),
            vec![json!({ "type": "finish", "finishReason": { "unified": unified, "raw": raw } })],
            "{raw}"
        );
    }
}

/// given a stream cut before [DONE] and before any finish reason, when the reply is read, then
/// the unfinished tool call is passed through unmodified and finish is interrupted, which the
/// agent does not take as an answer
#[test]
fn cut_stream_is_interrupted() {
    let cut = event(&choice(
        json!({ "tool_calls": [{ "index": 0, "id": "c", "function": { "name": "f", "arguments": "{\"a" } }] }),
        None,
    ));
    assert_eq!(
        json_parts(&read(&model_streaming(&cut))),
        vec![
            json!({ "type": "tool-call", "callId": "c", "name": "f", "input": "{\"a" }),
            json!({ "type": "finish", "finishReason": { "unified": "interrupted" } }),
        ]
    );

    // [DONE] without a finish reason is a finished reply of unknown kind; a finish reason
    // without [DONE] is kept.
    let body = event(&choice(json!({ "content": "Hi" }), None)) + DONE;
    assert_eq!(
        json_parts(&read(&model_streaming(&body))),
        vec![
            json!({ "type": "text-delta", "delta": "Hi" }),
            json!({ "type": "finish", "finishReason": { "unified": "other" } }),
        ]
    );
    let finished =
        event(&with_usage(choice(json!({}), Some("length")), json!({ "prompt_tokens": 3 })));
    assert_eq!(
        json_parts(&read(&model_streaming(&finished))),
        vec![json!({
            "type": "finish",
            "finishReason": { "unified": "length", "raw": "length" },
            "usage": { "inputTokens": 3 },
        })]
    );
}

/// given an error envelope or data that is not JSON inside a 200 stream, when the reply is read,
/// then the stream ends with one error part holding a ProviderError, and no finish part
#[test]
fn error_inside_a_stream() {
    let envelope = event(
        &json!({ "error": { "message": "overloaded", "type": "server_error", "code": null } }),
    );
    let body = event(&choice(json!({ "content": "Hel" }), None)) + &envelope + DONE;
    let read_parts = read(&model_streaming(&body));
    assert_eq!(read_parts.len(), 2);
    assert_eq!(json_parts(&read_parts[..1]), vec![json!({ "type": "text-delta", "delta": "Hel" })]);
    let failure: ProviderError = provider_error(&read_parts[1]);
    assert_eq!(
        (
            failure.status,
            failure.code,
            failure.provider_code.as_deref(),
            failure.message.as_str(),
            failure.retryable
        ),
        (200, ProviderErrorCode::ProviderError, Some("server_error"), "overloaded", false)
    );

    let invalid = read(&model_streaming("data: {not json\n\n"));
    assert_eq!(invalid.len(), 1);
    provider_error(&invalid[0]);
}
