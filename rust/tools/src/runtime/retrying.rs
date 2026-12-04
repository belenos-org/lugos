// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! `retrying` (ADR 0015, section 9): an idempotent tool runs again, with the very same context and
//! so the same idempotency key, after an error, `tool_failed` or `tool_timeout`.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    AbortSignal, BoxError, Effect, Elicitation, Tool, ToolContext, ToolErrorCode, ToolOutput,
    ToolSpec,
};
use serde_json::Value;
use std::sync::Arc;

/// The wait before retry `attempt` (1 for the first), in milliseconds, jitter included.
pub type Delay = Arc<dyn Fn(u32) -> u64 + Send + Sync>;

/// Waits the given milliseconds on the caller's runtime; it should end, with an error, once the
/// signal fires. lugos has no timer of its own.
pub type Sleep =
    Arc<dyn Fn(u64, AbortSignal) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync>;

/// How [`retrying`] retries: at most `max_retries` times, waiting `delay_ms(attempt)` with
/// `sleep` before each retry.
#[non_exhaustive]
pub struct RetryPolicy {
    /// The most retries after the first attempt.
    pub max_retries: u32,
    /// The wait before each retry.
    pub delay_ms: Delay,
    /// How a wait is spent.
    pub sleep: Sleep,
}

impl RetryPolicy {
    /// A policy of `max_retries` retries.
    pub fn new<D, S>(max_retries: u32, delay_ms: D, sleep: S) -> Self
    where
        D: Fn(u32) -> u64 + Send + Sync + 'static,
        S: Fn(u64, AbortSignal) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync + 'static,
    {
        Self { max_retries, delay_ms: Arc::new(delay_ms), sleep: Arc::new(sleep) }
    }
}

struct Retrying<C> {
    tool: Arc<dyn Tool<C>>,
    policy: Arc<RetryPolicy>,
}

/// Whether an outcome may be retried: an error, `tool_failed` or `tool_timeout`.
fn retryable(outcome: &Result<ToolOutput, BoxError>) -> bool {
    match outcome {
        Err(_) => true,
        Ok(ToolOutput::Error(error)) => {
            matches!(error.code, ToolErrorCode::ToolFailed | ToolErrorCode::ToolTimeout)
        }
        Ok(_) => false,
    }
}

/// Returns `tool` itself unless it is idempotent; otherwise a tool whose `execute` retries an
/// error, `tool_failed` or `tool_timeout` up to `max_retries` times, stops once `ctx.signal` fired,
/// and returns the last outcome. A sleep that fails ends the tool call with its error.
pub fn retrying<C: Send + Sync + 'static>(
    tool: Arc<dyn Tool<C>>,
    policy: RetryPolicy,
) -> Arc<dyn Tool<C>> {
    if !tool.idempotent() {
        return tool;
    }
    Arc::new(Retrying { tool, policy: Arc::new(policy) })
}

impl<C: Send + Sync + 'static> Tool<C> for Retrying<C> {
    fn spec(&self) -> ToolSpec {
        self.tool.spec()
    }

    fn effect(&self) -> Effect {
        self.tool.effect()
    }

    fn idempotent(&self) -> bool {
        true
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        self.tool.validate(input)
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        self.tool.needs_approval(input, ctx)
    }

    fn elicitation(&self, input: &Value) -> Option<Elicitation> {
        self.tool.elicitation(input)
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let (tool, policy) = (Arc::clone(&self.tool), Arc::clone(&self.policy));
        async move {
            let mut outcome = tool.execute(input.clone(), ctx.clone()).await;
            for retry in 1..=policy.max_retries {
                if !retryable(&outcome) || ctx.signal.is_aborted() {
                    break;
                }
                (policy.sleep)((policy.delay_ms)(retry), ctx.signal.clone()).await?;
                if ctx.signal.is_aborted() {
                    break;
                }
                outcome = tool.execute(input.clone(), ctx.clone()).await;
            }
            outcome
        }
        .boxed()
    }
}
