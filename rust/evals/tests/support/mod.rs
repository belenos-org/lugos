// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
#![allow(dead_code)] // each test file uses a part of the helpers
//! The helpers of lugos-evals' tests: recorded runs and the application's cited accessor.

pub mod agents;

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

/// Waits `ticks` polls, waking itself each time, so concurrent work can finish in any chosen
/// order on any executor.
pub async fn after(ticks: usize) {
    let mut left = ticks;
    futures::future::poll_fn(move |context| {
        if left == 0 {
            return std::task::Poll::Ready(());
        }
        left -= 1;
        context.waker().wake_by_ref();
        std::task::Poll::Pending
    })
    .await;
}

/// A word embedder standing in for `lugos-testing`'s hash embedder, which comes with `lugos-rag`
/// (M15 T21b): each run of ASCII letters and digits, lowercased, adds 1 to the dimension its
/// FNV-1a hash selects; a text without such a run embeds to a zero vector.
pub struct WordEmbedder {
    pub dimensions: usize,
}

impl lugos_core::EmbeddingPort for WordEmbedder {
    fn id(&self) -> &str {
        "test:words"
    }

    fn embed(
        &self,
        request: lugos_core::EmbeddingRequest,
    ) -> futures::future::BoxFuture<'_, Result<lugos_core::EmbeddingResponse, lugos_core::BoxError>>
    {
        use futures::FutureExt;
        let embed = |text: &String| {
            let mut vector = vec![0.0; self.dimensions];
            for word in text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()) {
                let hash = word.to_ascii_lowercase().bytes().fold(0x811c_9dc5_u32, |hash, byte| {
                    (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
                });
                vector[hash as usize % self.dimensions] += 1.0;
            }
            vector
        };
        let embeddings = request.values.iter().map(embed).collect();
        let response = lugos_core::EmbeddingResponse { embeddings, input_tokens: None };
        futures::future::ready(Ok(response)).boxed()
    }
}

/// The input of a case `q` expecting `expected` (none when `None`), whose run answers `output`.
pub fn answered(expected: Option<Value>, output: Value) -> ScorerInput {
    let mut case = EvalCase::new("q");
    case.expected = expected.map(|output| lugos_evals::Expected {
        output: Some(output),
        ..lugos_evals::Expected::default()
    });
    let events = vec![
        event(json!({ "type": "run.started", "runId": "r", "agent": "a" })),
        event(json!({ "type": "run.finished", "stopReason": "end", "output": output })),
    ];
    ScorerInput::new(case, events)
}

/// An agent `help-desk` whose scripted model answers `text` once, with `usage` when given, its
/// ids from `prefix` and its clock fixed at 0.
pub fn replying(
    text: &str,
    usage: Option<(u64, u64)>,
    prefix: &str,
    max_steps: u64,
) -> lugos_core::Agent {
    let mut finish = json!({ "type": "finish", "finishReason": { "unified": "stop" } });
    if let Some((input, output)) = usage {
        finish["usage"] = json!({ "inputTokens": input, "outputTokens": output });
    }
    let reply = vec![part(json!({ "type": "text-delta", "delta": text })), part(finish)];
    let mut options = lugos_core::AgentOptions::<()>::default();
    options.name = "help-desk".to_owned();
    options.clock = Some(std::sync::Arc::new(lugos_testing::fixed_clock(0, 0)));
    options.ids = Some(std::sync::Arc::new(lugos_testing::sequential_ids(prefix)));
    let model = std::sync::Arc::new(lugos_testing::fake_model(vec![reply]));
    lugos_core::define_agent(model, lugos_core::Budget::new(max_steps), options).expect("an agent")
}

/// Recorded events as a run of a golden set.
pub fn replayed(events: Vec<AgentEvent>) -> Result<lugos_evals::RunEvents, lugos_core::LugosError> {
    use futures::StreamExt;
    Ok(futures::stream::iter(events).boxed())
}
