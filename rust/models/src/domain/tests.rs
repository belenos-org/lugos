// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! What a cached model may store: a reply whose only `finish` or `error` part is its last, a
//! `finish` with unified `stop` or `tool-calls`.

use super::complete_reply::is_complete_reply;
use super::errors::{CacheEntryInvalid, PromptNotFound};
use lugos_core::ModelStreamPart;
use serde_json::json;

fn parts(value: serde_json::Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(value).expect("model stream parts")
}

/// Complete replies end with their only finish, stop or tool-calls; others are not complete.
#[test]
fn complete_replies() {
    let finish =
        |unified: &str| json!({ "type": "finish", "finishReason": { "unified": unified } });
    let delta = json!({ "type": "text-delta", "delta": "Hi" });
    let error = json!({ "type": "error", "error": "x" });
    assert!(is_complete_reply(&parts(json!([delta, finish("stop")]))));
    assert!(is_complete_reply(&parts(json!([finish("tool-calls")]))));
    for reply in [
        json!([]),
        json!([delta]),
        json!([delta, finish("length")]),
        json!([delta, error]),
        json!([error, finish("stop")]),
        json!([finish("stop"), finish("stop")]),
        json!([finish("stop"), delta]),
    ] {
        assert!(!is_complete_reply(&parts(reply.clone())), "{reply}");
    }
}

/// The coded errors write their code first, as the core's errors do.
#[test]
fn coded_errors() {
    let missing = PromptNotFound { message: "no prompt triage@9".to_owned() };
    assert_eq!(
        (missing.code(), missing.to_string()),
        ("prompt_not_found", "prompt_not_found: no prompt triage@9".to_owned())
    );
    let invalid = CacheEntryInvalid { key: "k-1".to_owned() };
    assert_eq!(invalid.code(), "cache_entry_invalid");
    assert_eq!(
        invalid.to_string(),
        "cache_entry_invalid: cachedModel: the entry under key k-1 is not a complete reply"
    );
}
