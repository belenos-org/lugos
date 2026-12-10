// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port packages/core/test/usage/return-an-image-from-a-tool.test.ts at M21's pin move
//! (ADR 0026 §7).
//!
//! Task: let a tool give the model an image besides its JSON answer. The tool returns
//! `tool_content(parts, output)`: the result is of kind `ToolResultKind::Content`, with `output`
//! (the JSON value) and `content` (the parts). Tool content is inline only: a part with a `url`, a
//! faulty part, or tool content from the end tool gives a `tool_failed` result, and the run goes
//! on.
//!
//! The model is a `ModelPort` written here: model call n streams turn n of a script. A provider
//! adapter that cannot carry tool content refuses the model call before sending it. A durable run
//! journals a write tool's tool content as the outcome `SettledOutcome::Attached`, with its output
//! and its parts.

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, FinishReason, ImagePart, JournalEntry,
    Message, ModelPort, ModelRequest, ModelStreamPart, RunOptions, Save, SavePort, SettledOutcome,
    StopReason, Tool, ToolCall, ToolContext, ToolOutput, ToolPart, ToolResult, ToolResultKind,
    ToolSpec, UnifiedFinishReason, UserPart, Written, define_agent, is_tool_content, tool_content,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// A model whose model call n streams turn n.
struct ScriptedModel {
    turns: Vec<Vec<ModelStreamPart>>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        requests.push(request);
        let turn = self.turns.get(requests.len() - 1).cloned().unwrap_or_default();
        stream::iter(turn).boxed()
    }
}

fn scripted_model(turns: Vec<Vec<ModelStreamPart>>) -> Arc<ScriptedModel> {
    Arc::new(ScriptedModel { turns, requests: Mutex::new(Vec::new()) })
}

/// A reply asking for each named tool, with no input.
fn calls(names: &[&str]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<ModelStreamPart> = names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let (call_id, name) = (format!("c{}", index + 1), (*name).to_owned());
            ModelStreamPart::ToolCall(ToolCall { call_id, name, input: "{}".to_owned() })
        })
        .collect();
    let finish = FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None };
    parts.push(ModelStreamPart::Finish { finish_reason: finish, usage: None });
    parts
}

fn answer(text: &str) -> Vec<ModelStreamPart> {
    let finish = FinishReason { unified: UnifiedFinishReason::Stop, raw: None };
    vec![
        ModelStreamPart::TextDelta { delta: text.to_owned() },
        ModelStreamPart::Finish { finish_reason: finish, usage: None },
    ]
}

/// A real 1×1 PNG, base64-encoded.
fn pixel() -> UserPart {
    UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: Some("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==".to_owned()),
        url: None,
    })
}

/// A tool with no input that returns what `output` makes.
struct Returning {
    spec: ToolSpec,
    effect: Effect,
    output: fn() -> ToolOutput,
}

impl Tool for Returning {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok((self.output)())).boxed()
    }
}

fn returning(
    name: &str,
    description: &str,
    effect: Effect,
    output: fn() -> ToolOutput,
) -> Arc<dyn Tool> {
    let schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
    let spec = ToolSpec {
        name: name.to_owned(),
        description: description.to_owned(),
        input_schema: schema,
    };
    Arc::new(Returning { spec, effect, output })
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

fn options(name: &str, tools: Vec<Arc<dyn Tool>>) -> AgentOptions {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.tools = tools;
    options
}

/// given a chart tool returning tool_content with a PNG and a JSON value, and one returning an
/// image by URL, when the agent runs, then the model reads a content result with both, and the URL
/// gives tool_failed
#[test]
fn a_tool_returns_an_image_and_its_json_value() {
    let plot = returning("plot_sales", "Plot the monthly sales.", Effect::Read, || {
        let parts = vec![UserPart::Text { text: "Monthly sales:".to_owned() }, pixel()];
        tool_content(parts, json!({ "months": 12 }))
    });
    // A URL in tool content would let the tool choose what the provider fetches: refused.
    let fetch_chart = returning("fetch_chart", "Find a chart online.", Effect::Read, || {
        let url = Some("https://example.test/c.png".to_owned());
        let image = ImagePart { media_type: "image/png".to_owned(), data: None, url };
        tool_content(vec![UserPart::Image(image)], Value::Null)
    });
    let model =
        scripted_model(vec![calls(&["plot_sales", "fetch_chart"]), answer("Sales peak in June.")]);
    let agent =
        define_agent(model.clone(), Budget::new(2), options("analyst", vec![plot, fetch_chart]))
            .expect("agent");

    let events: Vec<AgentEvent> =
        block_on(agent.run("How did sales go?", RunOptions::default()).expect("a run").collect());
    let found = results(&events);

    let chart = ToolResult {
        call_id: "c1".to_owned(),
        name: "plot_sales".to_owned(),
        kind: ToolResultKind::Content,
        output: json!({ "months": 12 }),
        content: Some(vec![UserPart::Text { text: "Monthly sales:".to_owned() }, pixel()]),
    };
    assert_eq!(found[0], chart);
    assert_eq!(found[1].kind, ToolResultKind::Error);
    assert_eq!(found[1].output["code"], "tool_failed");
    assert!(found[1].output.to_string().contains("tool content is inline only"));
    // The next model call carries both results; a provider adapter maps the parts.
    let tool_message =
        Message::Tool { content: found.into_iter().map(ToolPart::ToolResult).collect() };
    let requests = model.requests.lock().expect("unpoisoned").clone();
    assert_eq!(requests[1].messages.last(), Some(&tool_message));
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished {
            stop_reason: StopReason::End,
            output: Some(json!("Sales peak in June.")),
        })
    );

    // Tool content is a ToolOutput of its own: a JSON value with the same keys is not one.
    let made = tool_content(vec![pixel()], Value::Null);
    assert!(is_tool_content(&made));
    let look_alike = ToolOutput::Value(json!({ "content": [], "output": null }));
    assert!(!is_tool_content(&look_alike));
}

/// The application's record of a durable run: every save, answered `Ok`.
#[derive(Default)]
struct Record {
    saves: Mutex<Vec<Save>>,
}

impl SavePort for Record {
    fn journal(&self) -> &[JournalEntry] {
        &[]
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        self.saves.lock().expect("unpoisoned").push(save); // e.g. a row of the run record
        future::ready(Ok(Written::Ok)).boxed()
    }
}

/// given a durable run whose write tool returns tool_content, when it runs, then the journal
/// settles the call with the outcome attached, holding the output and the parts
#[test]
fn a_durable_run_journals_tool_content_as_attached() {
    let render =
        returning("render_chart", "Render and file the sales chart.", Effect::Write, || {
            tool_content(vec![pixel()], json!({ "filed": true }))
        });
    let model = scripted_model(vec![calls(&["render_chart"]), answer("Filed.")]);
    let agent = define_agent(model, Budget::new(2), options("filer", vec![render])).expect("agent");
    let record = Arc::new(Record::default());
    let mut run_options = RunOptions::default();
    run_options.durable = Some(record.clone());

    let result = block_on(agent.run("File the sales chart.", run_options).expect("a run").result());

    assert_eq!(result.stop_reason, Some(StopReason::End));
    let saves = record.saves.lock().expect("unpoisoned").clone();
    let settled = saves.iter().find_map(|save| match save {
        Save::Settle { entry } => entry.outcome.clone(),
        _ => None,
    });
    let attached = SettledOutcome::Attached {
        value: json!({ "filed": true }),
        content: vec![pixel()],
        usage: None,
    };
    assert_eq!(settled, Some(attached));
}
