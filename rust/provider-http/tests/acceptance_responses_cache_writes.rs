// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/responses-cache-writes.test.ts
//!
//! Open Responses cache writes: `usage.input_tokens_details.cache_write_tokens` of the terminal
//! response becomes `cacheWriteInputTokens` (lugos-29d). Every recorded live-m7 count is 0, so the
//! streams here are written by hand, with a count that no constant could give.

mod support;

use lugos_core::ModelRequest;
use lugos_provider_http::{HttpTransport, ResponsesOptions, resolvable};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Scripted, ask, json_parts, parts, reply};

/// A stream of one text delta, then `response.completed` with `usage`.
fn stream_with(usage: Value) -> String {
    let delta = json!({
        "type": "response.output_text.delta", "item_id": "msg_1", "output_index": 0,
        "content_index": 0, "delta": "Hello.", "sequence_number": 0,
    });
    let completed = json!({
        "type": "response.completed",
        "response": { "id": "resp_1", "status": "completed", "output": [], "usage": usage },
        "sequence_number": 1,
    });
    format!(
        "event: response.output_text.delta\ndata: {delta}\n\n\
         event: response.completed\ndata: {completed}\n\n"
    )
}

/// The last part, as JSON, the `responses('m')` model streams when every answer is `body`.
fn finish_of(body: &str) -> Value {
    let transport: Arc<dyn HttpTransport> =
        Arc::new(Scripted::new(vec![reply(200, &[("content-type", "text/event-stream")], body)]));
    let provider = support::provider_with(transport, |config| {
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
    });
    let model = provider.responses("m", ResponsesOptions::default()).expect("a model");
    let request: ModelRequest = ask("Say hello.");
    json_parts(&parts(model.as_ref(), request)).pop().expect("a part")
}

/// given an Open Responses stream whose terminal usage reports input_tokens_details {
/// cached_tokens: 3, cache_write_tokens: 7 }, and one whose input_tokens_details has no
/// cache_write_tokens, when each is streamed, then the first finish usage has cachedInputTokens 3
/// and cacheWriteInputTokens 7, and the second no cacheWriteInputTokens
#[test]
fn cache_writes() {
    let written = finish_of(&stream_with(json!({
        "input_tokens": 40, "output_tokens": 5, "total_tokens": 45,
        "input_tokens_details": { "cached_tokens": 3, "cache_write_tokens": 7 },
        "output_tokens_details": { "reasoning_tokens": 2 },
    })));
    assert_eq!(
        written,
        json!({
            "type": "finish",
            "finishReason": { "unified": "stop", "raw": "completed" },
            "usage": {
                "inputTokens": 40, "outputTokens": 5, "cachedInputTokens": 3,
                "cacheWriteInputTokens": 7, "reasoningTokens": 2,
            },
        })
    );
    let absent = finish_of(&stream_with(json!({
        "input_tokens": 40, "output_tokens": 5, "total_tokens": 45,
        "input_tokens_details": { "cached_tokens": 3 },
        "output_tokens_details": { "reasoning_tokens": 2 },
    })));
    assert_eq!(
        absent,
        json!({
            "type": "finish",
            "finishReason": { "unified": "stop", "raw": "completed" },
            "usage": { "inputTokens": 40, "outputTokens": 5, "cachedInputTokens": 3, "reasoningTokens": 2 },
        })
    );
    assert!(absent["usage"].get("cacheWriteInputTokens").is_none());
}
