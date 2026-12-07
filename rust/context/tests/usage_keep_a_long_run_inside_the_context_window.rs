// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/usage/keep-a-long-run-inside-the-context-window.test.ts
//!
//! Task: keep a long run inside the model's context window by replacing its oldest steps with a
//! summary that your own summarizer writes, without changing the run's transcript.
//! Guide: docs/guides/context.md, "The steps" and "Failure cases".

mod support;

use futures::FutureExt;
use futures::future;
use lugos_context::{CompactionMemo, CompactionOptions, OnUsage, Summary, TriggerView, compaction};
use lugos_core::{
    ErrorCode, Message, ModelStreamPart, ReportedUsage, RunOptions, Usage, json_text,
};
use lugos_testing::fake_model;
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{Settings, Stub, agent, parts, run, stub, user};

fn search(n: u64) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "tool-call", "callId": format!("c{n}"), "name": "search", "input": json!({ "page": n }).to_string() },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 100, "outputTokens": 5 } },
    ]))
}

/// given compaction with a size trigger, keepSteps 2, chunkSteps 2, your summarizer and a Map
/// memo, when a run of six steps is made, then later model calls send [system, summary, last
/// steps], and the summarizer’s usage reaches onUsage, not the run
#[test]
fn compaction_keeps_the_last_steps_and_a_summary() {
    let done = parts(json!([
        { "type": "text-delta", "delta": "The report is ready." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 100, "outputTokens": 5 } },
    ]));
    let model =
        Arc::new(fake_model(vec![search(1), search(2), search(3), search(4), search(5), done]));
    let summarized: Arc<Mutex<Vec<Vec<Message>>>> = Arc::default();
    let spent: Arc<Mutex<Vec<ReportedUsage>>> = Arc::default();
    // Your summarizer: in production, a model call of your own whose user message holds the head.
    let heads = summarized.clone();
    let summarize = move |head: Vec<Message>, _ctx| {
        let steps = head.iter().filter(|message| matches!(message, Message::Assistant { .. }));
        let mut summary = Summary::new(format!("Pages 1 to {} searched.", steps.count()));
        summary.usage = Some(ReportedUsage {
            input_tokens: Some(400),
            output_tokens: Some(30),
            ..ReportedUsage::default()
        });
        heads.lock().expect("unpoisoned").push(head);
        future::ready(Ok(summary)).boxed()
    };
    let memo: Arc<dyn CompactionMemo> = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    // A monotone trigger: the transcript only grows, so once true it stays true.
    let trigger = |view: &TriggerView<'_>| view.request_bytes > 1_000;
    let mut options = CompactionOptions::new(trigger, summarize, 2, 2, memo);
    let reached = spent.clone();
    let on_usage: OnUsage<()> =
        Arc::new(move |usage, _ctx| reached.lock().expect("unpoisoned").push(usage));
    options.on_usage = Some(on_usage);

    let outputs = (1..=5).map(|n| {
        let page = format!("page {}: {}", json_text(&json!({ "page": n })), "text ".repeat(50));
        (format!("c{n}"), json!(page))
    });
    let tool =
        Stub { outputs: outputs.collect(), ..stub("search", "Searches one page.", json!({})) };
    let settings = Settings {
        name: "researcher".to_owned(),
        instructions: Some("Write the report.".to_owned()),
        middleware: vec![compaction(options).expect("valid options")],
        max_steps: 6,
        ..Settings::default()
    };
    let agent = agent(model.clone(), vec![Arc::new(tool)], settings);

    let (_, result) = run(&agent, "Search pages until the report is ready.", RunOptions::default());

    assert_eq!(result.output, Some(json!("The report is ready.")));
    let last = model.requests().last().map(|request| request.messages.to_vec()).unwrap_or_default();
    assert_eq!(last[0], Message::System { content: "Write the report.".to_owned() });
    assert_eq!(last[1], user("Pages 1 to 2 searched."));
    // At least the last two steps are sent verbatim: the cut moves by whole chunks of two steps.
    let kept = last[2..].iter().filter(|message| matches!(message, Message::Assistant { .. }));
    assert_eq!(kept.count(), 3);
    // The summarizer ran once per move of the cut, and its usage is yours to count.
    let runs = summarized.lock().expect("unpoisoned").len();
    assert!(runs > 0);
    assert_eq!(spent.lock().expect("unpoisoned").len(), runs);
    // The run's usage holds the six model calls only.
    assert_eq!(result.usage, Usage { input_tokens: 600, output_tokens: 30, ..Usage::default() });
}

/// given keepSteps 0, when compaction is built, then it throws LugosConfigError
#[test]
fn keep_steps_zero_is_refused() {
    let memo: Arc<dyn CompactionMemo> = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    let summarize = |_, _| future::ready(Ok(Summary::new(""))).boxed();
    let options = CompactionOptions::<()>::new(|_: &TriggerView<'_>| true, summarize, 0, 1, memo);
    let error = compaction(options).err().map(|error| error.code);
    assert_eq!(error, Some(ErrorCode::ConfigInvalid));
}
