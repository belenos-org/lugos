// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/usage/compact-a-run-that-holds-images.test.ts
//!
//! Task: compact a run whose input holds an image. The trigger's `request_bytes` counts each
//! image or file part as `media_tokens`, as the run's budget does, not as its base64 size: give
//! compaction the agent's own `budget.media_tokens`. Your summarizer receives the head with its
//! images, which survive only through the text it writes.
//! Guide: docs/guides/context.md, "The steps". Ports
//! `packages/context/test/usage/compact-a-run-that-holds-images.test.ts` (M20).

use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_context::{CompactionMemo, CompactionOptions, Summary, TriggerView, compaction};
use lugos_core::{
    AgentOptions, BoxError, Budget, Effect, ImagePart, Message, ModelStreamPart, RunInput,
    RunOptions, StopReason, Tool, ToolContext, ToolOutput, ToolSpec, UserPart, define_agent,
};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

fn search(n: u64) -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "tool-call", "callId": format!("c{n}"), "name": "search", "input": json!({ "page": n }).to_string() },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
    .expect("stream parts")
}

/// The search tool: `page <input>` for each call.
struct Search;

impl Tool for Search {
    fn spec(&self) -> ToolSpec {
        let schema = json!({ "type": "object" });
        ToolSpec {
            name: "search".to_owned(),
            description: "Searches one page.".to_owned(),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::from(json!(format!("page {input}"))))).boxed()
    }
}

/// given a run whose input holds a large image, a budget whose mediaTokens is 1,000 and a
/// compaction given the same mediaTokens, when the run is made, then the trigger's requestBytes
/// counts the image as 1,000, far below its base64 size, and the summarizer receives the head
/// with the image
#[test]
fn compaction_counts_an_image_as_the_budget_does() {
    let media_tokens = 1_000; // the same estimate as the budget's, so both count alike
    let sizes: Arc<Mutex<Vec<u64>>> = Arc::default();
    let heads: Arc<Mutex<Vec<Vec<Message>>>> = Arc::default();
    let (seen, summarized) = (sizes.clone(), heads.clone());
    let trigger = move |view: &TriggerView<'_>| {
        seen.lock().expect("unpoisoned").push(view.request_bytes);
        view.request_bytes > 1_000
    };
    // Your summarizer: describe the images in the text, or they are gone from the request.
    let summarize = move |head: Vec<Message>, _ctx| {
        summarized.lock().expect("unpoisoned").push(head);
        future::ready(Ok(Summary::new("The user sent a chart of sales by month."))).boxed()
    };
    let memo: Arc<dyn CompactionMemo> = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    let mut options = CompactionOptions::new(trigger, summarize, 1, 1, memo);
    options.media_tokens = Some(media_tokens);

    let mut budget = Budget::new(4);
    budget.max_input_tokens = Some(20_000);
    budget.media_tokens = Some(media_tokens);
    let mut settings = AgentOptions::default();
    settings.name = "analyst".to_owned();
    settings.instructions = Some("Describe the chart.".to_owned());
    settings.tools = vec![Arc::new(Search)];
    settings.middleware = vec![compaction(options).expect("valid options")];
    let done = serde_json::from_value(json!([
        { "type": "text-delta", "delta": "The chart shows growth." },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
    .expect("stream parts");
    let model = Arc::new(fake_model(vec![search(1), search(2), done]));
    let agent = define_agent(model, budget, settings).expect("an agent");

    // A scanned chart, inline: 40,000 base64 characters.
    let chart = UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: Some("AAAA".repeat(10_000)),
        url: None,
    });
    let question = UserPart::Text { text: "What does it show?".to_owned() };
    let input = RunInput::from(vec![question.clone(), chart.clone()]);
    let mut handle = agent.run(input, RunOptions::default()).expect("the run starts");
    futures::executor::block_on(handle.by_ref().collect::<Vec<_>>());
    let result = futures::executor::block_on(handle.result());

    assert_eq!(result.stop_reason, Some(StopReason::End));
    let sizes = sizes.lock().expect("unpoisoned");
    assert!(sizes[0] > media_tokens);
    assert!(sizes[0] < media_tokens + 1_000);
    let heads = heads.lock().expect("unpoisoned");
    assert_eq!(heads[0][0], Message::User { content: vec![question, chart] });
}
