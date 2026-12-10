// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The tool port.

use super::BoxError;
use super::signal::AbortSignal;
use crate::domain::decision::Elicitation;
use crate::domain::messages::UserPart;
use crate::domain::model_call::ToolSpec;
use crate::domain::tool_call::{Effect, ToolElicitation, ToolError};
use crate::domain::usage::PartialUsage;
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use serde_json::Value;
use std::sync::{Arc, Mutex, PoisonError};

/// What a tool receives besides its input. `context` is the caller's own value.
#[derive(Debug)]
#[non_exhaustive]
pub struct ToolContext<C = ()> {
    /// The caller's own value.
    pub context: Arc<C>,
    /// The step of the tool call.
    pub step: u64,
    /// The tool call's id.
    pub call_id: String,
    /// `runId:step:index`, stable across an interrupt, a resume and a recovery: forward it to the
    /// service.
    pub idempotency_key: String,
    /// The user's answer: set only when a resumed, approved elicitation call runs;
    /// `Some(Value::Null)` is a value.
    pub answer: Option<Value>,
    /// The `carry` of the [`ToolElicitation`] the call returned, when it runs again on resume.
    pub carry: Option<Value>,
    /// The run's abort signal. lugos never cancels a running tool: a tool that should stop on
    /// abort watches this signal.
    pub signal: AbortSignal,
    /// Whether the call is still open to reports, and the usage reported so far.
    pub(crate) reported: Arc<Mutex<(bool, Option<PartialUsage>)>>,
}

impl<C> ToolContext<C> {
    /// The context of a tool call, with no answer, no carry and a signal that never fires.
    pub fn new(context: Arc<C>, step: u64, call_id: String, idempotency_key: String) -> Self {
        let (signal, reported) = (AbortSignal::default(), Arc::new(Mutex::new((true, None))));
        Self {
            context,
            step,
            call_id,
            idempotency_key,
            answer: None,
            carry: None,
            signal,
            reported,
        }
    }

    /// Reports usage the tool spent, such as a subagent's model calls. The reports of one call
    /// are summed and charged when it settles; a report after that is ignored. A missing count
    /// is zero; `estimated`, as a child run's usage may hold, marks the charge.
    pub fn report_usage(&self, usage: PartialUsage) {
        let mut reported = self.reported.lock().unwrap_or_else(PoisonError::into_inner);
        if reported.0 {
            reported.1 = Some(reported.1.unwrap_or_default().add(&usage));
        }
    }
}

/// A copy that shares the caller's value, the signal and the usage reports of the same tool call,
/// so that a wrapper can execute a tool again with the very same context.
impl<C> Clone for ToolContext<C> {
    fn clone(&self) -> Self {
        Self {
            context: Arc::clone(&self.context),
            step: self.step,
            call_id: self.call_id.clone(),
            idempotency_key: self.idempotency_key.clone(),
            answer: self.answer.clone(),
            carry: self.carry.clone(),
            signal: self.signal.clone(),
            reported: Arc::clone(&self.reported),
        }
    }
}

/// What a tool's `execute` returns: a value, a coded error, a question for the user, or tool
/// content.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub enum ToolOutput {
    /// A JSON value, sent to the model as the result.
    Value(Value),
    /// A coded error result `{ code, message }`.
    Error(ToolError),
    /// A question: the run is interrupted, and an approved resume runs the call again.
    Elicitation(ToolElicitation),
    /// Tool content, made by [`tool_content`]: a result of kind `content`.
    Content {
        /// The inline parts.
        content: Vec<UserPart>,
        /// The JSON value.
        output: Value,
    },
}

/// What a tool returns to give the model text, images or PDFs besides its JSON `output`. Its
/// parts are inline only: a `url` part, a faulty part or tool content from the end tool gives a
/// `tool_failed` result.
#[must_use]
pub fn tool_content(content: Vec<UserPart>, output: Value) -> ToolOutput {
    ToolOutput::Content { content, output }
}

/// True for tool content, as [`tool_content`] makes it.
#[must_use]
pub fn is_tool_content(output: &ToolOutput) -> bool {
    matches!(output, ToolOutput::Content { .. })
}

impl From<Value> for ToolOutput {
    fn from(value: Value) -> Self {
        Self::Value(value)
    }
}

impl From<ToolError> for ToolOutput {
    fn from(error: ToolError) -> Self {
        Self::Error(error)
    }
}

impl From<ToolElicitation> for ToolOutput {
    fn from(elicitation: ToolElicitation) -> Self {
        Self::Elicitation(elicitation)
    }
}

/// A tool the model may call. `spec` is what the model sees; `validate` checks the parsed input.
/// The provided methods are the reference's absent options: no validation beyond JSON, not
/// idempotent, no approval, no question.
pub trait Tool<C = ()>: Send + Sync {
    /// The tool as the model sees it.
    fn spec(&self) -> ToolSpec;

    /// What it does to the world.
    fn effect(&self) -> Effect;

    /// True when executing it again with the same idempotency key has no further effect.
    fn idempotent(&self) -> bool {
        false
    }

    /// Checks the parsed input: the value the tool runs with, or the issues sent back to the model.
    ///
    /// # Errors
    ///
    /// The issues, when the input is not valid.
    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        Ok(input)
    }

    /// Whether the validated input needs an approval before it runs.
    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        let _ = (input, ctx);
        future::ready(Ok(false)).boxed()
    }

    /// What to ask the user for the validated input; a call to such a tool always interrupts.
    fn elicitation(&self, input: &Value) -> Option<Elicitation> {
        let _ = input;
        None
    }

    /// Runs the tool. An error fails the tool call (`tool_failed`), not the run.
    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>>;
}
