// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Compaction of media messages (ADR 0025 §7 and §9): the trigger's `request_bytes` counts a
//! media part as the core's input bound does, `media_tokens` instead of its base64 `data`, and
//! the summarizer receives the head with its media parts. Ports
//! `packages/context/test/acceptance/media-compaction.test.ts` (M20), under `Ports: none` until
//! the pin moves (ADR 0026 §7).

mod support;

use futures::future;
use futures::{FutureExt, StreamExt};
use lugos_context::{CompactionMemo, CompactionOptions, Summary, TriggerView, compaction};
use lugos_core::{MEDIA_TOKENS, Message, RunInput, RunOptions, StopReason, ToolSpec, UserPart};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{Settings, Stub, agent, answer, call, stub};

/// 30,000 base64 characters: far more than the bound of a media part.
fn data() -> String {
    "AAAA".repeat(7_500)
}

fn input() -> Vec<UserPart> {
    serde_json::from_value(json!([
        { "type": "text", "text": "Find the record in this scan." },
        { "type": "image", "mediaType": "image/png", "data": data() },
        { "type": "file", "mediaType": "application/pdf", "url": "https://files.example.test/order.pdf" },
    ]))
    .expect("parts")
}

/// The bound of ADR 0025 §9 for messages and tools: JSON bytes without `data`, plus media.
fn bound(messages: &Value, tools: &[ToolSpec], media_tokens: u64) -> u64 {
    fn strip(value: &mut Value, media: &mut u64) {
        match value {
            Value::Object(entries) => {
                *media += u64::from(entries.contains_key("url"));
                *media += u64::from(entries.remove("data").is_some());
                entries.values_mut().for_each(|item| strip(item, media));
            }
            Value::Array(items) => items.iter_mut().for_each(|item| strip(item, media)),
            _ => {}
        }
    }
    let mut media = 0;
    let mut value = json!({ "messages": messages, "tools": tools });
    strip(&mut value, &mut media);
    lugos_core::json_text(&value).len() as u64 + media * media_tokens
}

struct Compacted {
    views: Vec<(Value, u64)>,
    heads: Vec<Vec<Message>>,
    tools: Vec<ToolSpec>,
    stop_reason: Option<StopReason>,
}

fn compacted(media_tokens: Option<u64>) -> Compacted {
    let views: Arc<Mutex<Vec<(Value, u64)>>> = Arc::default();
    let heads: Arc<Mutex<Vec<Vec<Message>>>> = Arc::default();
    let (seen, summarized) = (views.clone(), heads.clone());
    let trigger = move |view: &TriggerView<'_>| {
        let messages = serde_json::to_value(view.messages).expect("JSON");
        seen.lock().expect("unpoisoned").push((messages, view.request_bytes));
        true
    };
    let summarize = move |head: Vec<Message>, _ctx| {
        let mut heads = summarized.lock().expect("unpoisoned");
        heads.push(head);
        future::ready(Ok(Summary::new(format!("summary {}", heads.len())))).boxed()
    };
    let memo: Arc<dyn CompactionMemo> = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    let mut options = CompactionOptions::new(trigger, summarize, 1, 1, memo);
    options.media_tokens = media_tokens;
    let model = Arc::new(fake_model(vec![
        call("c1", "lookup", r#"{"n":1}"#),
        call("c2", "lookup", r#"{"n":2}"#),
        call("c3", "lookup", r#"{"n":3}"#),
        answer("Found it."),
    ]));
    let outputs = (1..=3).map(|n| (format!("c{n}"), json!(format!("record {{\"n\":{n}}}"))));
    let lookup =
        Stub { outputs: outputs.collect(), ..stub("lookup", "Looks up a record.", json!({})) };
    let settings = Settings {
        name: "researcher".to_owned(),
        instructions: Some("Find the record.".to_owned()),
        middleware: vec![compaction(options).expect("valid options")],
        max_steps: 4,
        ..Settings::default()
    };
    let agent = agent(model.clone(), vec![Arc::new(lookup)], settings);
    let mut handle = agent.run(RunInput::from(input()), RunOptions::default()).expect("a run");
    futures::executor::block_on(handle.by_ref().collect::<Vec<_>>());
    let stop_reason = futures::executor::block_on(handle.result()).stop_reason;
    let tools = model.requests().first().map(|request| request.tools.clone()).unwrap_or_default();
    let views = std::mem::take(&mut *views.lock().expect("unpoisoned"));
    let heads = std::mem::take(&mut *heads.lock().expect("unpoisoned"));
    Compacted { views, heads, tools, stop_reason }
}

/// FR-MED12: given a compaction whose head holds an image and a PDF by URL, with the default
/// mediaTokens and then 500, when a run is compacted, then summarize receives the head with its
/// media parts, and the trigger's requestBytes counts each media part as mediaTokens (default
/// MEDIA_TOKENS) plus the JSON bytes without its data, a URL part's own bytes counting, never the
/// base64 length
#[test]
fn the_trigger_counts_media_as_media_tokens_and_the_head_keeps_them() {
    let by_default = compacted(None);
    assert_eq!(by_default.stop_reason, Some(StopReason::End));
    assert_eq!(by_default.heads[0][0], Message::User { content: input() });
    assert!(by_default.views.len() > 1);
    for (messages, request_bytes) in &by_default.views {
        assert_eq!(*request_bytes, bound(messages, &by_default.tools, MEDIA_TOKENS));
        assert!(*request_bytes < data().len() as u64);
    }

    let small = compacted(Some(500));
    let (messages, request_bytes) = &small.views[0];
    assert_eq!(*request_bytes, bound(messages, &small.tools, 500));
    assert_eq!(by_default.views[0].1 - request_bytes, 2 * (MEDIA_TOKENS - 500));
}
