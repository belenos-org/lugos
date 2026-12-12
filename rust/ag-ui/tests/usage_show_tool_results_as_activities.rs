// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/show-tool-results-as-activities.test.ts
//!
//! Task: show a tool's result as a piece of interface. The `activities` function turns an event
//! into an activity that the page renders.

mod support;

use lugos_ag_ui::{AguiActivity, AguiHandlerOptions, agui_handler};
use lugos_core::AgentEvent;
use serde_json::{Map, json};
use std::sync::Arc;
use support::{Tasks, client_run, count, reply, run_body, scripted, start, tool};

/// A weather card for each forecast result, a summary when the run ends, nothing otherwise.
fn cards(event: &AgentEvent) -> Option<AguiActivity> {
    match event {
        AgentEvent::ToolResult { result } if result.name == "forecast" => Some(AguiActivity {
            message_id: format!("card-{}", result.call_id),
            activity_type: "weather-card".to_owned(),
            content: Map::from_iter([("forecast".to_owned(), result.output.clone())]),
            replace: Some(true),
        }),
        AgentEvent::RunFinished { stop_reason, .. } => Some(AguiActivity {
            message_id: "summary".to_owned(),
            activity_type: "run-summary".to_owned(),
            content: Map::from_iter([("stopReason".to_owned(), json!(stop_reason))]),
            replace: None,
        }),
        _ => None,
    }
}

/// given an activities function that renders forecast results, when a run calls forecast and clock,
/// then exactly one weather card follows the forecast result, and the summary comes right before
/// RUN_FINISHED
#[test]
fn a_card_follows_its_result_and_a_summary_the_run() {
    let calls = [("call-1", "forecast", r#"{"city":"Lyon"}"#), ("call-2", "clock", "{}")];
    let script = vec![reply(&[], &calls), reply(&["Sunny, 24 degrees."], &[])];
    let weather = json!({ "city": "Lyon", "sky": "sunny", "high": 24 });
    let tools = vec![tool("forecast", weather.clone()), tool("clock", json!({ "time": "20:00" }))];
    let tasks = Tasks::default();
    let mut options = AguiHandlerOptions::new(scripted(script, tools).0, start, tasks.spawn());
    options.activities = Some(Arc::new(cards));

    let client = client_run(&tasks, &agui_handler(options), &run_body("run-1"));

    let result = client
        .events
        .iter()
        .position(|event| event["type"] == "TOOL_CALL_RESULT" && event["toolCallId"] == "call-1");
    let card = json!({
        "type": "ACTIVITY_SNAPSHOT",
        "messageId": "card-call-1",
        "activityType": "weather-card",
        "content": { "forecast": weather },
        "replace": true,
    });
    assert_eq!(client.events[result.expect("the result") + 1], card);
    assert_eq!(count(&client.events, "ACTIVITY_SNAPSHOT"), 2);
    // A terminal event stays last: the run's own activity comes just before it.
    let summary = &client.events[client.events.len() - 2];
    assert_eq!(summary["messageId"], "summary");
    assert_eq!(summary["content"], json!({ "stopReason": "end" }));
    assert_eq!(client.last()["result"], "Sunny, 24 degrees.");
}
