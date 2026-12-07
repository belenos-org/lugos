// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/usage/offer-only-the-tools-a-step-needs.test.ts
//!
//! Task: offer the model only the tools a step needs, with your own selection rule, and see a
//! hidden tool refused.
//! Guide: docs/guides/context.md, "The steps" and "Failure cases".

mod support;

use futures::FutureExt;
use futures::future;
use lugos_context::{ToolSelectionOptions, tool_selection};
use lugos_core::{AgentEvent, Effect, RunOptions, StepContext, ToolSpec};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::Arc;
use support::{Settings, Stub, agent, answer, call, run, stub, tool_names};

fn tool(name: &str, effect: Effect) -> Arc<dyn lugos_core::Tool> {
    Arc::new(Stub { effect, ..stub(name, &format!("The {name} tool."), json!({})) })
}

/// given toolSelection whose select offers the search tools while the user asks a question,
/// when the model calls a hidden tool anyway, then the request lists only the selected tools, the
/// hidden call gets tool_not_offered and never runs, and the run goes on
#[test]
fn a_hidden_tool_is_refused_and_the_run_goes_on() {
    // Your rule: a keyword here; an embedding search in production.
    let select = |ctx: &StepContext, _: &[ToolSpec]| {
        let last = serde_json::to_string(&ctx.messages.last()).unwrap_or_default();
        let names: &[&str] =
            if last.contains('?') { &["search_docs"] } else { &["search_docs", "open_ticket"] };
        future::ready(Ok(names.iter().map(|name| (*name).to_owned()).collect())).boxed()
    };
    let model =
        Arc::new(fake_model(vec![call("c1", "open_ticket", "{}"), answer("See the setup page.")]));
    let mut options = ToolSelectionOptions::new(select);
    options.always = vec!["help".to_owned()];
    let tools = vec![
        tool("search_docs", Effect::Read),
        tool("open_ticket", Effect::Write),
        tool("help", Effect::Read),
    ];
    let settings = Settings {
        name: "helpdesk".to_owned(),
        middleware: vec![tool_selection(options)],
        max_steps: 2,
        ..Settings::default()
    };
    let agent = agent(model.clone(), tools, settings);

    let (events, result) = run(&agent, "How do I set it up?", RunOptions::default());

    assert_eq!(tool_names(&model.requests())[0], ["search_docs", "help"]);
    let results: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => serde_json::to_value(result).ok(),
            _ => None,
        })
        .collect();
    assert_eq!(
        results,
        [json!({
            "callId": "c1", "name": "open_ticket", "kind": "error",
            "output": { "code": "tool_not_offered", "message": "Tool not offered at this step: open_ticket" },
        })]
    );
    assert_eq!(result.output, Some(json!("See the setup page.")));
}
