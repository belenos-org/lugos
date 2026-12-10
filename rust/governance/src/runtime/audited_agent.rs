// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The audited agent (ADR 0017, section 6; ADR 0021, section 5): it owns the iteration of the
//! inner run and gives the sink an entry for each auditable event before yielding it. A sink
//! failure is fail-closed: a resume is never pulled, a run in progress is aborted and drained,
//! and the outer stream ends with `run.error` coded `audit_failed`. A Rust run handle has no
//! abort and an abort signal no `any`: the inner run gets the wrapper's own signal, which fires
//! when the caller's does, as the wrapper polls.

use super::audit::{AuditFailed, AuditOptions};
use crate::domain::audit::{AuditEntry, RunIds, event_entry, resume_entries};
use futures::future::{BoxFuture, Either, select};
use futures::stream::{BoxStream, Stream, StreamExt, unfold};
use lugos_core::{
    AbortController, Agent, AgentEvent, Approvals, LugosError, RunHandle, RunInput, RunOptions,
    RunResult, SerializedRunState,
};
use std::collections::VecDeque;
use std::pin::Pin;
use std::task::{Context, Poll};

/// An agent whose runs give audit entries; made by [`audited_agent`]. It is its own handle type,
/// not an `Agent` (divergence D-38).
pub struct AuditedAgent<C = ()> {
    agent: Agent<C>,
    options: AuditOptions,
}

/// Wraps `agent`: a resume's `run.started` and `approval.applied` entries are written before its
/// first pull; a new run's `run.started` when its event arrives; then `hook.decision`,
/// `approval.raised` and `run.ended`. Each entry is accepted before its event is yielded and
/// before the next pull.
#[must_use]
pub fn audited_agent<C>(agent: Agent<C>, options: AuditOptions) -> AuditedAgent<C> {
    AuditedAgent { agent, options }
}

impl<C: Send + Sync + 'static> AuditedAgent<C> {
    /// The agent's name.
    #[must_use]
    pub fn name(&self) -> &str {
        self.agent.name()
    }

    /// Starts an audited run, as [`Agent::run`] does; nothing happens until it is polled.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::run`].
    pub fn run(
        &self,
        input: impl Into<RunInput>,
        options: RunOptions<C>,
    ) -> Result<AuditedRunHandle, LugosError> {
        let (own, caller, options) = own_signal(options);
        let inner = self.agent.run(input, options)?;
        let run = RunIds { run_id: String::new(), agent: self.agent.name().to_owned() };
        Ok(self.wrap(inner, own, caller, run, None))
    }

    /// Resumes an interrupted run, as [`Agent::resume`] does: its `run.started` and
    /// `approval.applied` entries are written when it is first polled, before the inner run.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::resume`].
    pub fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions<C>,
    ) -> Result<AuditedRunHandle, LugosError> {
        let (own, caller, options) = own_signal(options);
        let entries = resume_entries(state, &approvals, self.options.content());
        let inner = self.agent.resume(state, approvals, options)?;
        let run = RunIds { run_id: state.run_id.clone(), agent: state.agent.clone() };
        Ok(self.wrap(inner, own, caller, run, Some(entries)))
    }

    fn wrap(
        &self,
        inner: RunHandle,
        own: AbortController,
        caller: Option<BoxFuture<'static, ()>>,
        run: RunIds,
        resume: Option<Vec<AuditEntry>>,
    ) -> AuditedRunHandle {
        let flow = Flow {
            inner,
            options: self.options.clone(),
            own,
            caller,
            resumed: resume.is_some(),
            resume,
            run,
            out: VecDeque::new(),
            done: false,
        };
        AuditedRunHandle { stream: unfold(flow, Flow::step).boxed(), seen: Vec::new() }
    }
}

/// The options with the wrapper's own signal, the controller, and the caller's signal fired.
fn own_signal<C>(
    mut options: RunOptions<C>,
) -> (AbortController, Option<BoxFuture<'static, ()>>, RunOptions<C>) {
    let own = AbortController::new();
    let caller = options.signal.replace(own.signal()).map(|signal| signal.fired());
    (own, caller, options)
}

/// The state of an audited run's stream.
struct Flow {
    inner: RunHandle,
    options: AuditOptions,
    own: AbortController,
    caller: Option<BoxFuture<'static, ()>>,
    resume: Option<Vec<AuditEntry>>,
    resumed: bool,
    run: RunIds,
    out: VecDeque<AgentEvent>,
    done: bool,
}

impl Flow {
    /// The next event of the inner run; when the caller's signal fires, the inner run's fires.
    async fn pull(&mut self) -> Option<AgentEvent> {
        if let Some(fired) = self.caller.as_mut() {
            // The caller's signal is polled first: a run aborted between two pulls stops there.
            match select(fired, self.inner.next()).await {
                Either::Right((event, _)) => return event,
                Either::Left(_) => {
                    self.own.abort();
                    self.caller = None;
                }
            }
        }
        self.inner.next().await
    }

    /// Ends the stream with `run.error` coded `audit_failed`.
    fn refused(&mut self, error: &AuditFailed) {
        self.done = true;
        self.out.push_back(AgentEvent::RunError { error: error.serializable() });
    }

    async fn step(mut self) -> Option<(AgentEvent, Self)> {
        if let Some(entries) = self.resume.take() {
            for entry in entries {
                if let Err(error) = self.options.send(entry, self.options.tenant.as_deref()).await {
                    let (run_id, agent) = (self.run.run_id.clone(), self.run.agent.clone());
                    self.out.push_back(AgentEvent::RunStarted { run_id, agent, model: None });
                    self.refused(&error);
                    break;
                }
            }
        }
        if let Some(event) = self.out.pop_front() {
            return Some((event, self));
        }
        if self.done {
            return None;
        }
        let event = self.pull().await?;
        if let AgentEvent::RunStarted { run_id, agent, .. } = &event {
            self.run = RunIds { run_id: run_id.clone(), agent: agent.clone() };
        }
        let fields = event_entry(&event, &self.run, self.options.content(), self.resumed);
        if let Some(fields) = fields {
            if let Err(error) = self.options.send(fields, self.options.tenant.as_deref()).await {
                // Nothing runs after the refused entry: the inner run saves its end, unyielded.
                self.own.abort();
                while self.inner.next().await.is_some() {}
                self.refused(&error);
                return self.out.pop_front().map(|event| (event, self));
            }
        }
        Some((event, self))
    }
}

/// A run of an audited agent: its events, each yielded once its entry is accepted, and its
/// result. Dropping it drops the inner run, unaudited: abort it through `RunOptions::signal` and
/// read its result to audit the rest.
pub struct AuditedRunHandle {
    stream: BoxStream<'static, AgentEvent>,
    seen: Vec<AgentEvent>,
}

impl AuditedRunHandle {
    /// The run's result, folded from its events; awaiting it runs and audits the rest of the
    /// run.
    pub async fn result(mut self) -> RunResult {
        while self.next().await.is_some() {}
        RunResult::from_events(&self.seen)
    }
}

impl Stream for AuditedRunHandle {
    type Item = AgentEvent;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<AgentEvent>> {
        let this = self.get_mut();
        let polled = this.stream.poll_next_unpin(context);
        if let Poll::Ready(Some(event)) = &polled {
            this.seen.push(event.clone());
        }
        polled
    }
}
