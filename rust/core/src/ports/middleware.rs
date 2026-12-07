// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The middleware port: hooks consulted at fixed points of a run.

use super::BoxError;
use super::signal::AbortSignal;
use crate::domain::decision::{Decision, HookName};
use crate::domain::messages::{History, Message};
use crate::domain::model_call::PreparedRequest;
use crate::domain::tool_call::{ToolCall, ToolResult};
use crate::domain::usage::Usage;
use futures::future::BoxFuture;
use std::sync::Arc;

/// What a hook sees of the current step. `usage` is the run's usage so far, the sum of its
/// `usage` events, so that a `before_model` hook can apply the caller's own quota or price policy.
#[derive(Debug)]
#[non_exhaustive]
pub struct StepContext<C = ()> {
    /// The run's id.
    pub run_id: String,
    /// The step.
    pub step: u64,
    /// The transcript so far.
    pub messages: History,
    /// The run's usage so far.
    pub usage: Usage,
    /// The caller's own value.
    pub context: Arc<C>,
    /// The run's abort signal, which a slow `prepare_model` hook watches.
    pub signal: AbortSignal,
}

impl<C> StepContext<C> {
    /// A step's context.
    pub fn new(
        run_id: String,
        step: u64,
        messages: History,
        usage: Usage,
        context: Arc<C>,
    ) -> Self {
        Self { run_id, step, messages, usage, context, signal: AbortSignal::default() }
    }
}

/// A hook's decision, or the error that fails the run.
pub type Decided = BoxFuture<'static, Result<Decision, BoxError>>;

/// A `before_model` hook.
pub type BeforeModel<C> = Arc<dyn Fn(StepContext<C>) -> Decided + Send + Sync>;
/// An `after_model` hook, given the reply as an assistant message.
pub type AfterModel<C> = Arc<dyn Fn(StepContext<C>, Message) -> Decided + Send + Sync>;
/// A `before_tool` hook.
pub type BeforeTool<C> = Arc<dyn Fn(StepContext<C>, ToolCall) -> Decided + Send + Sync>;
/// An `after_tool` hook.
pub type AfterTool<C> = Arc<dyn Fn(StepContext<C>, ToolCall, ToolResult) -> Decided + Send + Sync>;
/// A `prepare_model` hook: it rewrites the request of a model call.
pub type PrepareModel<C> = Arc<
    dyn Fn(StepContext<C>, PreparedRequest) -> BoxFuture<'static, Result<PreparedRequest, BoxError>>
        + Send
        + Sync,
>;

/// Hooks run in declaration order; the first decision other than `Proceed` short-circuits the
/// rest. `prepare_model` makes no decision: each one rewrites the previous one's request, a view
/// sent to the model and never stored, whose system messages must be unchanged and whose tools
/// must be the agent's own (`request_invalid`). Start from `Middleware::default()` and set the
/// hooks it implements; a hook left `None` is not consulted.
#[non_exhaustive]
pub struct Middleware<C = ()> {
    /// Before each model call.
    pub before_model: Option<BeforeModel<C>>,
    /// After each model reply.
    pub after_model: Option<AfterModel<C>>,
    /// Before each tool call runs.
    pub before_tool: Option<BeforeTool<C>>,
    /// After each tool call settles.
    pub after_tool: Option<AfterTool<C>>,
    /// Before each model call, after `before_model`: rewrites its request.
    pub prepare_model: Option<PrepareModel<C>>,
}

impl<C> Default for Middleware<C> {
    fn default() -> Self {
        Self {
            before_model: None,
            after_model: None,
            before_tool: None,
            after_tool: None,
            prepare_model: None,
        }
    }
}

impl<C> Clone for Middleware<C> {
    fn clone(&self) -> Self {
        Self {
            before_model: self.before_model.clone(),
            after_model: self.after_model.clone(),
            before_tool: self.before_tool.clone(),
            after_tool: self.after_tool.clone(),
            prepare_model: self.prepare_model.clone(),
        }
    }
}

impl<C> Middleware<C> {
    /// The decision hooks this middleware implements, in the order a run reaches them.
    #[must_use]
    pub fn hooks(&self) -> Vec<HookName> {
        [
            (self.before_model.is_some(), HookName::BeforeModel),
            (self.after_model.is_some(), HookName::AfterModel),
            (self.before_tool.is_some(), HookName::BeforeTool),
            (self.after_tool.is_some(), HookName::AfterTool),
        ]
        .into_iter()
        .filter_map(|(implemented, hook)| implemented.then_some(hook))
        .collect()
    }
}
