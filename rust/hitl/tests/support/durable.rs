// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The durable scenario of the reference's kill-point harness, reduced to what the desk tests
//! need: the publisher agent (search, publish, notify) over a model that answers by the shape of
//! its request, and a save port that dies after a chosen save.

use super::from_json;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentOptions, BoxError, Budget, Clock, Effect, JournalEntry, Message, ModelPort,
    ModelRequest, ModelStreamPart, Save, SavePort, Tool, ToolContext, ToolOutput, ToolSpec,
    Written, define_agent,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub const AGENT: &str = "publisher";
pub const INPUT: &str = "Publish the review and notify the subscribers.";
pub const ANSWER: &str = "Published and notified.";

/// The world outside the processes: the idempotency key of each `publish` and `notify` call.
#[derive(Default, Clone)]
pub struct World {
    pub published: Arc<Mutex<Vec<String>>>,
    pub sent: Arc<Mutex<Vec<String>>>,
}

/// Step 1 calls the three tools in one batch; a request ending with tool results is answered.
struct Publisher;

impl ModelPort for Publisher {
    fn id(&self) -> &str {
        "test:publisher"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let usage = json!({ "inputTokens": 10, "outputTokens": 5 });
        let answered = matches!(request.messages.last(), Some(Message::Tool { .. }));
        let parts = if answered {
            json!([
                { "type": "text-delta", "delta": ANSWER },
                { "type": "finish", "finishReason": { "unified": "stop" }, "usage": usage },
            ])
        } else {
            json!([
                { "type": "tool-call", "callId": "c-search", "name": "search", "input": "{\"q\":\"review\"}" },
                { "type": "tool-call", "callId": "c-publish", "name": "publish", "input": "{\"id\":\"review-1\"}" },
                { "type": "tool-call", "callId": "c-notify", "name": "notify", "input": "{\"list\":\"subscribers\"}" },
                { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": usage },
            ])
        };
        let parts: Vec<ModelStreamPart> = from_json(parts);
        stream::iter(parts).boxed()
    }
}

struct ScenarioTool {
    name: &'static str,
    effect: Effect,
    approval: bool,
    keys: Option<Arc<Mutex<Vec<String>>>>,
}

impl Tool for ScenarioTool {
    fn spec(&self) -> ToolSpec {
        from_json(
            json!({ "name": self.name, "description": "A scenario tool.", "inputSchema": { "type": "object" } }),
        )
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn idempotent(&self) -> bool {
        self.name == "notify"
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.approval)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        if let Some(keys) = &self.keys {
            keys.lock().expect("unpoisoned").push(ctx.idempotency_key.clone());
        }
        future::ready(Ok(ToolOutput::Value(json!(format!("{} done", self.name))))).boxed()
    }
}

/// The scenario's agent in a fresh process: `maxSteps: 3`, run ids `<prefix>N`.
pub fn scenario(
    clock: Arc<dyn Clock>,
    publish_needs_approval: bool,
    prefix: &str,
    world: &World,
) -> Agent {
    let tool = |name, effect, approval, keys: Option<&Arc<Mutex<Vec<String>>>>| -> Arc<dyn Tool> {
        Arc::new(ScenarioTool { name, effect, approval, keys: keys.cloned() })
    };
    let mut options = AgentOptions::default();
    options.name = AGENT.to_owned();
    options.tools = vec![
        tool("search", Effect::Read, false, None),
        tool("publish", Effect::Write, publish_needs_approval, Some(&world.published)),
        tool("notify", Effect::External, false, Some(&world.sent)),
    ];
    options.clock = Some(clock);
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    define_agent(Arc::new(Publisher), Budget::new(3), options).expect("a valid agent")
}

/// A save port that dies once `dies` holds for an applied save: that save is applied, then it and
/// every later one answer `lost`, so the run stops as a killed process would, its record left as
/// the kill left it. (A Rust test cannot leave a run pending forever without blocking.)
pub struct Dying {
    inner: Arc<dyn SavePort>,
    dies: Box<dyn Fn(&Save) -> bool + Send + Sync>,
    dead: AtomicBool,
}

impl Dying {
    pub fn new(
        inner: Arc<dyn SavePort>,
        dies: impl Fn(&Save) -> bool + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self { inner, dies: Box::new(dies), dead: AtomicBool::new(false) })
    }
}

impl SavePort for Dying {
    fn journal(&self) -> &[JournalEntry] {
        self.inner.journal()
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        async move {
            if self.dead.load(Ordering::SeqCst) {
                return Ok(Written::Lost);
            }
            let dies = (self.dies)(&save);
            let written = self.inner.save(save).await?;
            if dies {
                self.dead.store(true, Ordering::SeqCst);
                return Ok(Written::Lost);
            }
            Ok(written)
        }
        .boxed()
    }
}

/// The key of a begin save, if it is one.
pub fn begin_key(save: &Save) -> Option<&str> {
    match save {
        Save::Begin { entry } => Some(entry.key.as_str()),
        _ => None,
    }
}
