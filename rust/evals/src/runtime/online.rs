// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Online scoring off the hot path (ADR 0014, section 9): a wrapper that re-yields every event
//! unchanged and queues the scoring of an ended run. No timer and no executor: the scorings run
//! when the caller drives `flush()`, every failure goes to `on_error`, and a full queue drops the
//! run.

use super::scorers::Scorer;
use crate::domain::feedback::{Feedback, FeedbackLink, feedback_from};
use crate::domain::score::{EvalCase, NotScoredCode, ScoreResult, ScorerInput};
use futures::future::{BoxFuture, FutureExt};
use futures::stream::{FuturesUnordered, Stream, StreamExt};
use lugos_core::{
    Agent, AgentEvent, Approvals, BoxError, Clock, LugosError, RunHandle, RunInput, RunOptions,
    RunResult, SerializedRunState,
};
use std::collections::BTreeMap;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

/// Chooses the runs to score.
pub type SampleFn = Arc<dyn Fn(&ScorerInput) -> bool + Send + Sync>;

/// Receives the feedback records of a scored run.
pub type SinkFn =
    Arc<dyn Fn(Vec<Feedback>) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync>;

/// Links a run's feedback to the caller's trace.
pub type LinkFn = Arc<dyn Fn(&str) -> FeedbackLink + Send + Sync>;

/// Receives the id of a run dropped for a full queue.
pub type DropFn = Arc<dyn Fn(&str) + Send + Sync>;

/// Receives a failure of a scorer or of the sink.
pub type ErrorFn = Arc<dyn Fn(&(dyn std::error::Error + Send + Sync + 'static)) + Send + Sync>;

/// `sample(run)` chooses the runs to score (no default rate); results go to `sink`, timed by
/// `clock` and linked by `link(run_id)`. At most `max_pending` scorings (default 64) are pending;
/// beyond, a run is dropped and reported to `on_drop`.
#[derive(Clone)]
#[non_exhaustive]
pub struct OnlineOptions {
    /// The scorers.
    pub scorers: Vec<Scorer>,
    /// Chooses the runs to score.
    pub sample: SampleFn,
    /// Receives each scored run's feedback.
    pub sink: SinkFn,
    /// Times the feedback.
    pub clock: Arc<dyn Clock>,
    /// Links a run's feedback to the caller's trace.
    pub link: Option<LinkFn>,
    /// The most scorings pending.
    pub max_pending: usize,
    /// Receives each failure of a scorer or of the sink.
    pub on_error: Option<ErrorFn>,
    /// Receives the id of each run dropped for a full queue.
    pub on_drop: Option<DropFn>,
}

impl OnlineOptions {
    /// Options scoring the runs `sample` chooses with `scorers`, into `sink`, timed by `clock`.
    pub fn new(
        scorers: Vec<Scorer>,
        sample: impl Fn(&ScorerInput) -> bool + Send + Sync + 'static,
        sink: impl Fn(Vec<Feedback>) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync + 'static,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            scorers,
            sample: Arc::new(sample),
            sink: Arc::new(sink),
            clock,
            link: None,
            max_pending: 64,
            on_error: None,
            on_drop: None,
        }
    }
}

/// What a scored agent shares with its runs: the options and the pending scorings.
struct Shared {
    options: OnlineOptions,
    pending: Mutex<FuturesUnordered<BoxFuture<'static, ()>>>,
}

impl Shared {
    fn report(&self, error: &(dyn std::error::Error + Send + Sync + 'static)) {
        if let Some(on_error) = &self.options.on_error {
            on_error(error);
        }
    }

    /// Queues the scoring of a run that ended with `run.finished` (not interrupted) or
    /// `run.error`, if sampled and if the queue has room.
    fn ended(self: &Arc<Self>, events: Vec<AgentEvent>) {
        let Some(AgentEvent::RunStarted { run_id, .. }) = events.first().cloned() else { return };
        match events.last() {
            Some(AgentEvent::RunFinished { stop_reason, .. })
                if *stop_reason != lugos_core::StopReason::Interrupted => {}
            Some(AgentEvent::RunError { .. }) => {}
            _ => return,
        }
        let input = ScorerInput::new(EvalCase::new(run_id.clone()), events);
        if !(self.options.sample)(&input) {
            return;
        }
        let pending = self.pending.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if pending.len() >= self.options.max_pending {
            if let Some(on_drop) = &self.options.on_drop {
                on_drop(&run_id);
            }
            return;
        }
        pending.push(Arc::clone(self).score(input, run_id).boxed());
    }

    async fn score(self: Arc<Self>, input: ScorerInput, run_id: String) {
        let mut scores = BTreeMap::new();
        for scorer in &self.options.scorers {
            let result = scorer.score(&input).await.unwrap_or_else(|error| {
                self.report(&error);
                ScoreResult::not_scored(error.message).with_code(NotScoredCode::ScorerFailed)
            });
            scores.insert(scorer.name.clone(), result);
        }
        let link = self.options.link.as_ref().map(|link| link(&run_id));
        let records = feedback_from(&run_id, &scores, self.options.clock.as_ref(), link.as_ref());
        if let Err(error) = (self.options.sink)(records).await {
            self.report(error.as_ref());
        }
    }
}

/// An agent whose ended runs are scored; `flush()` runs the pending scorings.
pub struct ScoredAgent<C = ()> {
    agent: Agent<C>,
    shared: Arc<Shared>,
}

/// Wraps `agent` so that each run that ends with `run.finished` or `run.error` is scored by the
/// options' scorers, with `case = { id: run_id }`. A run interrupted for approval is scored when
/// its resume ends; a run dropped before its end is not scored.
#[must_use]
pub fn scored_agent<C>(agent: Agent<C>, options: OnlineOptions) -> ScoredAgent<C> {
    let shared = Arc::new(Shared { options, pending: Mutex::default() });
    ScoredAgent { agent, shared }
}

impl<C: Send + Sync + 'static> ScoredAgent<C> {
    /// The agent's name.
    #[must_use]
    pub fn name(&self) -> &str {
        self.agent.name()
    }

    /// Starts a run, as [`Agent::run`] does.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::run`].
    pub fn run(
        &self,
        input: impl Into<RunInput>,
        options: RunOptions<C>,
    ) -> Result<ScoredRunHandle, LugosError> {
        Ok(self.wrap(self.agent.run(input, options)?))
    }

    /// Resumes an interrupted run, as [`Agent::resume`] does.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::resume`].
    pub fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions<C>,
    ) -> Result<ScoredRunHandle, LugosError> {
        Ok(self.wrap(self.agent.resume(state, approvals, options)?))
    }

    fn wrap(&self, inner: RunHandle) -> ScoredRunHandle {
        ScoredRunHandle {
            inner,
            events: Vec::new(),
            shared: Arc::clone(&self.shared),
            ended: false,
        }
    }

    /// Runs the pending scorings; completes once none is pending.
    // The scorings run only when the caller drives this future (divergence D-15).
    pub fn flush(&self) -> impl Future<Output = ()> + Send + use<C> {
        let shared = Arc::clone(&self.shared);
        futures::future::poll_fn(move |context| {
            let mut pending =
                shared.pending.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            loop {
                match pending.poll_next_unpin(context) {
                    Poll::Ready(Some(())) => {}
                    Poll::Ready(None) => return Poll::Ready(()),
                    Poll::Pending => return Poll::Pending,
                }
            }
        })
    }
}

/// A run of a scored agent: its events, unchanged, and its result.
pub struct ScoredRunHandle {
    inner: RunHandle,
    events: Vec<AgentEvent>,
    shared: Arc<Shared>,
    ended: bool,
}

impl ScoredRunHandle {
    /// The run's result, folded from its events; awaiting it runs the rest of the run.
    pub async fn result(mut self) -> RunResult {
        while self.next().await.is_some() {}
        RunResult::from_events(&self.events)
    }
}

impl Stream for ScoredRunHandle {
    type Item = AgentEvent;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<AgentEvent>> {
        let this = self.get_mut();
        let polled = this.inner.poll_next_unpin(context);
        match &polled {
            Poll::Ready(Some(event)) => this.events.push(event.clone()),
            Poll::Ready(None) if !this.ended => {
                this.ended = true;
                this.shared.ended(this.events.clone());
            }
            _ => {}
        }
        polled
    }
}
