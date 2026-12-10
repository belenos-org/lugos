// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port the entry M20 added to
//! packages/core/test/acceptance/answers-and-tool-errors.test.ts at M21's pin move (ADR 0026 §7).
//!
//! Tool content (M20, ADR 0025 §4): inline parts and a JSON value, a result of kind content.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, Budget, Decision, Effect, ImagePart, JournalEntry, Message, Middleware, RunOptions,
    Save, SettledOutcome, StopReason, ToolOutput, ToolPart, ToolResult, ToolResultKind, UserPart,
    define_agent, tool_content,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::save_port::save_port;
use support::{ScriptedModel, TestTool, settings, text, tool, tool_turn};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/// A tool that returns `output` whatever its input.
fn returning(name: &str, output: ToolOutput, effect: Effect) -> TestTool {
    let mut made = tool(name, move |_, _| futures::future::ready(Ok(output.clone())).boxed());
    made.effect = effect;
    made
}

fn image(media_type: &str, data: Option<&str>, url: Option<&str>) -> UserPart {
    let (data, url) = (data.map(str::to_owned), url.map(str::to_owned));
    UserPart::Image(ImagePart { media_type: media_type.to_owned(), data, url })
}

fn results(events: &[AgentEvent]) -> Vec<ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

/// FR-MED9: given a tool returning toolContent([png], {ok: true}), one returning a part with a
/// url, one with a faulty part, and the end tool returning tool content, when a durable run calls
/// them, then the first result is kind content with output and content, seen by afterTool and
/// journaled as outcome attached, and the url part, the faulty part and the end tool each give
/// tool_failed naming the rule
#[test]
fn tool_content_results() {
    let png = image("image/png", Some(PNG_DATA), None);
    let parts = vec![UserPart::Text { text: "The chart:".to_owned() }, png.clone()];
    let link = image("image/png", None, Some("https://example.test/a.png"));
    let svg = image("image/svg+xml", Some(PNG_DATA), None);
    let tools = vec![
        returning("snap", tool_content(parts.clone(), json!({ "ok": true })), Effect::External),
        returning("link", tool_content(vec![link], Value::Null), Effect::Read),
        returning("bad", tool_content(vec![svg], Value::Null), Effect::Read),
    ];
    let seen = Arc::new(Mutex::new(Vec::new()));
    let watched = Arc::clone(&seen);
    let mut watch = Middleware::default();
    watch.after_tool = Some(Arc::new(move |_, _, result| {
        watched.lock().expect("unpoisoned").push(result);
        futures::future::ready(Ok(Decision::Proceed)).boxed()
    }));
    let calls = [("c1", "snap", "{}"), ("c2", "link", "{}"), ("c3", "bad", "{}")];
    let model = Arc::new(ScriptedModel::new(vec![tool_turn(&calls), text(&["done"])]));
    let mut options = settings::<()>("a");
    options.tools = tools.into_iter().map(TestTool::arc).collect();
    options.middleware = vec![watch];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("agent");
    let durable = Arc::new(save_port());
    let mut run_options = RunOptions::default();
    run_options.durable = Some(durable.clone());
    let events = block_on(durable.collect(agent.run("Show me", run_options).expect("a run")));
    let found = results(&events);

    let attached = ToolResult {
        call_id: "c1".to_owned(),
        name: "snap".to_owned(),
        kind: ToolResultKind::Content,
        output: json!({ "ok": true }),
        content: Some(parts.clone()),
    };
    assert_eq!(found[0], attached);
    let seen = seen.lock().expect("unpoisoned").clone();
    assert_eq!(seen.iter().find(|result| result.name == "snap"), Some(&attached));
    let settles: Vec<JournalEntry> = durable
        .saved()
        .into_iter()
        .filter_map(|save| match save {
            Save::Settle { entry } => Some(entry),
            _ => None,
        })
        .collect();
    let outcome =
        SettledOutcome::Attached { value: json!({ "ok": true }), content: parts, usage: None };
    let key = "id-1:1:0".to_owned();
    assert_eq!(settles, [JournalEntry { key, attempt: None, outcome: Some(outcome) }]);
    for (result, rule) in [
        (&found[1], "tool content is inline only: part 0 holds a url"),
        (
            &found[2],
            "part 0: an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not image/svg+xml",
        ),
    ] {
        assert_eq!(
            (result.kind, &result.output["code"]),
            (ToolResultKind::Error, &json!("tool_failed"))
        );
        assert!(result.output.to_string().contains(rule), "{}", result.output);
    }
    let tool = Message::Tool { content: found.into_iter().map(ToolPart::ToolResult).collect() };
    assert_eq!(model.sent()[1].messages.last(), Some(&tool));
    assert!(matches!(
        events.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));

    // The end tool's value is the run's JSON output: tool content cannot be one.
    let ending = Arc::new(ScriptedModel::new(vec![tool_turn(&[("c1", "answer", "{}")])]));
    let mut options = settings::<()>("a");
    let shot = tool_content(vec![png], json!("shot"));
    options.tools = vec![returning("answer", shot, Effect::Read).arc()];
    options.end_on = Some("answer".to_owned());
    let answering = define_agent(ending, Budget::new(1), options).expect("agent");
    let ended: Vec<AgentEvent> =
        block_on(answering.run("Answer", RunOptions::default()).expect("a run").collect());
    let failed = ToolResult {
        call_id: "c1".to_owned(),
        name: "answer".to_owned(),
        kind: ToolResultKind::Error,
        output: json!({
            "code": "tool_failed",
            "message": "the end tool cannot return tool content: the run output is JSON",
        }),
        content: None,
    };
    assert_eq!(results(&ended), [failed]);
    assert_eq!(
        ended.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::MaxSteps, output: None })
    );
}
