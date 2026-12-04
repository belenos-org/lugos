// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
#![allow(dead_code)] // each test file uses a part of the helpers
//! The helpers of lugos-evals' tests: recorded runs and the application's cited accessor.

use lugos_core::{AgentEvent, RunResult};
use lugos_evals::{EvalCase, Passage, ScorerInput};
use serde_json::{Value, json};

/// An event from its JSON form.
pub fn event(value: Value) -> AgentEvent {
    serde_json::from_value(value).expect("an event")
}

/// The ids an answer cites as `[passage id]` in its text, as the application decides.
pub fn cited_in_text(result: &RunResult) -> Vec<String> {
    let Some(Value::String(text)) = &result.output else { return Vec::new() };
    let mut ids = Vec::new();
    let mut rest = text.as_str();
    while let Some(open) = rest.find('[') {
        rest = &rest[open + 1..];
        match rest.find(']') {
            Some(0) => {}
            Some(close) if !rest[..close].contains('[') => ids.push(rest[..close].to_owned()),
            Some(_) => continue,
            None => break,
        }
    }
    ids
}

/// A passage in the citation shape that retrieval tools return (`lugos-rag` returns this shape),
/// its source given.
pub fn passage_from(id: &str, source: Value) -> Passage {
    serde_json::from_value(json!({
        "id": id,
        "documentId": id.split('#').next().unwrap_or(id),
        "content": format!("Content of {id}."),
        "similarity": 0.8,
        "source": source,
    }))
    .expect("a passage")
}

/// A recorded `tool.result` event: what a scorer reads to learn what was retrieved.
pub fn tool_result(name: &str, output: Value, kind: &str) -> AgentEvent {
    let result =
        json!({ "callId": format!("call-{name}"), "name": name, "kind": kind, "output": output });
    event(json!({ "type": "tool.result", "result": result }))
}

/// The scorer input of case `q1` and the events of one run, as the application logged them,
/// ending with `answer`.
pub fn recorded_run(events: Vec<AgentEvent>, answer: &str) -> ScorerInput {
    let mut all =
        vec![event(json!({ "type": "run.started", "runId": "run-1", "agent": "help-desk" }))];
    all.extend(events);
    all.push(event(json!({ "type": "run.finished", "stopReason": "end", "output": answer })));
    ScorerInput::new(EvalCase::new("q1"), all)
}

/// A `read` tool written in the test, returning `output`, with an object input schema.
pub struct Returning {
    pub name: String,
    pub description: String,
    pub output: Value,
}

impl lugos_core::Tool for Returning {
    fn spec(&self) -> lugos_core::ToolSpec {
        let schema = json!({ "type": "object" });
        lugos_core::ToolSpec {
            name: self.name.clone(),
            description: self.description.clone(),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> lugos_core::Effect {
        lugos_core::Effect::Read
    }

    fn execute(
        &self,
        _input: Value,
        _ctx: lugos_core::ToolContext,
    ) -> futures::future::BoxFuture<'static, Result<lugos_core::ToolOutput, lugos_core::BoxError>>
    {
        use futures::FutureExt;
        futures::future::ready(Ok(lugos_core::ToolOutput::Value(self.output.clone()))).boxed()
    }
}

/// A stream part from its JSON form.
pub fn part(value: Value) -> lugos_core::ModelStreamPart {
    serde_json::from_value(value).expect("a stream part")
}

/// Every event of a run, in order.
pub fn collect(handle: lugos_core::RunHandle) -> Vec<AgentEvent> {
    use futures::StreamExt;
    futures::executor::block_on(handle.collect())
}
