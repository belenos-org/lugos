// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! `todo_tool` (ADR 0016, section 10): an opt-in planning tool whose list lives only in its tool
//! results, and a middleware that denies parallel calls, whose order would be ambiguous.

use crate::domain::todos::{read_todos, todos_schema};
use futures::FutureExt;
use futures::future::{BoxFuture, ready};
use lugos_core::{
    AssistantPart, BoxError, Decision, Effect, Message, Middleware, Tool, ToolContext, ToolOutput,
    ToolSpec,
};
use serde_json::{Value, json};
use std::sync::Arc;

const GUIDANCE: &str = "Write your plan as a todo list and keep it up to date as you work. \
Send the whole list each time: it replaces the previous one. \
Each item has a content and a status: pending, in_progress or completed. \
Keep one item in_progress at a time, and mark an item completed as soon as it is done. \
Call this tool at most once per reply.";

/// The options of [`todo_tool`]: the tool's name (`write_todos` by default) and description (the
/// guidance the model reads, by default).
#[derive(Debug, Clone, Default)]
#[non_exhaustive]
pub struct TodoOptions {
    /// The tool's name.
    pub name: Option<String>,
    /// The tool's description.
    pub description: Option<String>,
}

/// The todo tool and the middleware to give the same agent.
pub struct TodoTool<C = ()> {
    /// The tool.
    pub tool: Arc<dyn Tool<C>>,
    /// The middleware that denies every call to the tool when one reply holds more than one.
    pub middleware: Middleware<C>,
}

struct Todos(ToolSpec);

impl<C> Tool<C> for Todos {
    fn spec(&self) -> ToolSpec {
        self.0.clone()
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn idempotent(&self) -> bool {
        true
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        read_todos(&input).map(|todos| json!({ "todos": todos })).map_err(|issue| vec![issue])
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        ready(Ok(ToolOutput::Value(input["todos"].clone()))).boxed()
    }
}

/// Returns the todo tool, `read` and idempotent, and its middleware. The tool keeps no state: its
/// result is the validated list, so the list survives an interrupt, a resume and a recovery with
/// the transcript, and it never reaches the system role.
pub fn todo_tool<C: 'static>(options: TodoOptions) -> TodoTool<C> {
    let name = options.name.unwrap_or_else(|| "write_todos".to_owned());
    let description = options.description.unwrap_or_else(|| GUIDANCE.to_owned());
    let spec = ToolSpec { name: name.clone(), description, input_schema: todos_schema() };
    let mut middleware = Middleware::default();
    middleware.before_tool = Some(Arc::new(move |ctx, call| {
        let reply = ctx.messages.iter().rev().find_map(|message| match message {
            Message::Assistant { content } => Some(content),
            _ => None,
        });
        let calls = |part: &&AssistantPart| matches!(part, AssistantPart::ToolCall(each) if each.name == name);
        let count = reply.map_or(0, |parts| parts.iter().filter(calls).count());
        let decision = if call.name != name || count < 2 {
            Decision::Proceed
        } else {
            Decision::Deny {
                reason: format!("{name} was called {count} times in one reply: call it once"),
            }
        };
        ready(Ok(decision)).boxed()
    }));
    TodoTool { tool: Arc::new(Todos(spec)), middleware }
}
