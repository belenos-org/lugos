// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The traced agent (ADR 0010, section 5): it runs the inner agent, re-yields every event
//! unchanged and applies the folds' span operations and measurements to the caller's tracer and
//! meter, with explicit contexts only.

use super::carrier::TraceCarrier;
use super::clock::SystemClock;
use super::telemetry::{Counter, Histogram, Meter, Span, SpanKind, Tracer};
use crate::domain::metrics::{INSTRUMENTS, MetricFold};
use crate::domain::spans::{
    Attributes, Content, OpKind, Prompt, Redact, SpanOp, TraceState, spans,
};
use futures::future::{BoxFuture, FutureExt};
use futures::stream::{Stream, StreamExt};
use futures::task::noop_waker;
use lugos_core::{
    AbortController, Agent, AgentEvent, Approvals, Clock, LugosError, RunHandle, RunInput,
    RunOptions, RunResult, SerializedRunState, StopReason,
};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

/// The function that gives a run its [`TraceCarrier`], from the run's options.
pub type CarrierFn<C, X> = Arc<dyn Fn(&RunOptions<C>) -> Option<TraceCarrier<X>> + Send + Sync>;

/// The function that gives the caller's attributes of a run's agent span, from its options.
pub type RunAttributesFn<C> = Arc<dyn Fn(&RunOptions<C>) -> Attributes + Send + Sync>;

/// The options of [`traced_agent`]. `tracer` is the caller's, from its own provider. `clock` times
/// the spans (default: the system time); `parent` holds the agent span's parent (default: none, a
/// root span); `content` records the run's input and output and the tool calls' arguments and
/// results (default: none). `agent_id`, the caller's stable id, is recorded as `gen_ai.agent.id`
/// on every span; `run_attributes` gives the caller's attributes of each run's agent span
/// (strings, numbers or booleans), which lugos's own overwrite; neither has a default. `prompt` is
/// recorded on each `chat` span only. `redact` replaces what must not be recorded in each content
/// attribute, string leaf by string leaf; without content it is never called. `meter`, the
/// caller's, records the GenAI metrics: its instruments are created once, by [`traced_agent`].
/// `carrier` gives each run's [`TraceCarrier`], which the run's spans fill.
#[non_exhaustive]
pub struct TraceOptions<C, T: Tracer> {
    /// The caller's tracer.
    pub tracer: T,
    /// The clock that times the spans.
    pub clock: Option<Arc<dyn Clock>>,
    /// The context holding the agent span's parent.
    pub parent: Option<T::Context>,
    /// Whether spans record message content.
    pub content: Content,
    /// The caller's agent id.
    pub agent_id: Option<String>,
    /// The caller's prompt.
    pub prompt: Option<Prompt>,
    /// The caller's redaction of recorded content.
    pub redact: Option<Redact>,
    /// The caller's meter.
    pub meter: Option<Arc<dyn Meter>>,
    /// Each run's carrier.
    pub carrier: Option<CarrierFn<C, T::Context>>,
    /// The caller's attributes of each run's agent span.
    pub run_attributes: Option<RunAttributesFn<C>>,
}

impl<C, T: Tracer> TraceOptions<C, T> {
    /// The options with `tracer` and no other choice made.
    pub fn new(tracer: T) -> Self {
        Self {
            tracer,
            clock: None,
            parent: None,
            content: Content::None,
            agent_id: None,
            prompt: None,
            redact: None,
            meter: None,
            carrier: None,
            run_attributes: None,
        }
    }
}

/// What a traced agent wraps: an agent's name and its runs. [`Agent`] is one; any other source of
/// a run's events can be.
pub trait Traceable<C>: Send + Sync {
    /// A run: its events, in order.
    type Run: Stream<Item = AgentEvent> + Unpin + Send + 'static;

    /// The agent's name.
    fn name(&self) -> &str;

    /// Starts a run on `input`.
    ///
    /// # Errors
    ///
    /// The agent's refusal to start the run.
    fn run(&self, input: RunInput, options: RunOptions<C>) -> Result<Self::Run, LugosError>;
}

impl<C: Send + Sync + 'static> Traceable<C> for Agent<C> {
    type Run = RunHandle;

    fn name(&self) -> &str {
        Agent::name(self)
    }

    fn run(&self, input: RunInput, options: RunOptions<C>) -> Result<RunHandle, LugosError> {
        Agent::run(self, input, options)
    }
}

/// What the runs of one traced agent share.
struct Tracing<T: Tracer> {
    tracer: T,
    clock: Arc<dyn Clock>,
    parent: Option<T::Context>,
    instruments: Vec<(&'static str, Instrument)>,
}

enum Instrument {
    Histogram(Box<dyn Histogram>),
    Counter(Box<dyn Counter>),
}

/// An agent whose runs record the spans and metrics of the GenAI semantic conventions; made by
/// [`traced_agent`].
pub struct TracedAgent<A, C, T: Tracer> {
    agent: A,
    tracing: Arc<Tracing<T>>,
    state: TraceState,
    carrier: Option<CarrierFn<C, T::Context>>,
    run_attributes: Option<RunAttributesFn<C>>,
}

/// Wraps `agent`: its runs record spans through `options.tracer`. Creates the meter's instruments
/// and nothing else: nothing is traced until a run is polled.
pub fn traced_agent<A, C, T: Tracer>(
    agent: A,
    options: TraceOptions<C, T>,
) -> TracedAgent<A, C, T> {
    let TraceOptions { tracer, clock, parent, content, agent_id, prompt, redact, meter, .. } =
        options;
    let clock = clock.unwrap_or_else(|| Arc::new(SystemClock));
    let instruments = meter.map_or_else(Vec::new, |meter| {
        let create = |&(name, unit, buckets): &(&'static str, &str, Option<&[f64]>)| {
            let instrument = match buckets {
                Some(buckets) => Instrument::Histogram(meter.create_histogram(name, unit, buckets)),
                None => Instrument::Counter(meter.create_counter(name, unit)),
            };
            (name, instrument)
        };
        INSTRUMENTS.iter().map(create).collect()
    });
    let tracing = Arc::new(Tracing { tracer, clock, parent, instruments });
    let state = TraceState { content, agent_id, prompt, redact, ..TraceState::default() };
    let (carrier, run_attributes) = (options.carrier, options.run_attributes);
    TracedAgent { agent, tracing, state, carrier, run_attributes }
}

impl<A: Traceable<C>, C, T: Tracer> TracedAgent<A, C, T> {
    /// The inner agent's name.
    pub fn name(&self) -> &str {
        self.agent.name()
    }

    /// Starts a traced run on `input`; nothing happens until it is polled.
    ///
    /// # Errors
    ///
    /// The inner agent's errors.
    pub fn run(
        &self,
        input: impl Into<RunInput>,
        options: RunOptions<C>,
    ) -> Result<TracedRun<A::Run, T>, LugosError> {
        let input = input.into();
        let conversation = options.conversation.as_ref().and_then(|each| each.id.clone());
        self.start(Some(input.clone()), conversation, options, |agent, options| {
            agent.run(input, options)
        })
    }

    /// Starts the traced run that `run` makes, with the caller's `options` and its own signal.
    fn start<R: Stream<Item = AgentEvent> + Unpin>(
        &self,
        input: Option<RunInput>,
        conversation: Option<String>,
        mut options: RunOptions<C>,
        run: impl FnOnce(&A, RunOptions<C>) -> Result<R, LugosError>,
    ) -> Result<TracedRun<R, T>, LugosError> {
        let run_attributes = self.run_attributes.as_ref().map(|given| given(&options));
        let carrier = self.carrier.as_ref().and_then(|given| given(&options));
        let mut state = TraceState { input, conversation, ..self.state.clone() };
        state.run_attributes = run_attributes.unwrap_or_default();
        let own = AbortController::new();
        let caller = options.signal.replace(own.signal()).map(|signal| signal.fired());
        let inner = run(&self.agent, options)?;
        let metrics = (!self.tracing.instruments.is_empty()).then(MetricFold::default);
        let (tracing, seen) = (Arc::clone(&self.tracing), Vec::new());
        let (open, agent_context, ended) = (Vec::new(), None, false);
        Ok(TracedRun {
            inner,
            own,
            caller,
            seen,
            tracing,
            state,
            open,
            agent_context,
            metrics,
            carrier,
            ended,
        })
    }
}

impl<C: Send + Sync + 'static, T: Tracer> TracedAgent<Agent<C>, C, T> {
    /// Continues an interrupted or saved run, traced, as [`Agent::resume`] does; the agent span
    /// keeps the run's id.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::resume`].
    pub fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions<C>,
    ) -> Result<TracedRun<RunHandle, T>, LugosError> {
        let given = options.conversation.as_ref().and_then(|each| each.id.clone());
        let saved = state.conversation.as_ref().map(|each| each.id.clone());
        self.start(None, given.or(saved), options, |agent, options| {
            agent.resume(state, approvals, options)
        })
    }
}

/// A traced run: a [`Stream`] of the inner run's events, unchanged, and [`TracedRun::result`].
/// The caller's abort signal still aborts the run. Dropping it before the run ended aborts the run
/// and ends its open spans.
pub struct TracedRun<R: Stream<Item = AgentEvent> + Unpin, T: Tracer> {
    inner: R,
    own: AbortController,
    caller: Option<BoxFuture<'static, ()>>,
    seen: Vec<AgentEvent>,
    tracing: Arc<Tracing<T>>,
    state: TraceState,
    /// The caller's open spans, by key, in the order they started.
    open: Vec<(String, T::Span)>,
    agent_context: Option<T::Context>,
    metrics: Option<MetricFold>,
    carrier: Option<TraceCarrier<T::Context>>,
    ended: bool,
}

// The span and context values are never pinned: only `inner`, which is `Unpin`, is polled.
impl<R: Stream<Item = AgentEvent> + Unpin, T: Tracer> Unpin for TracedRun<R, T> {}

impl<R: Stream<Item = AgentEvent> + Unpin, T: Tracer> TracedRun<R, T> {
    /// The run's result, folded from its events; awaiting it runs the rest of the run.
    pub async fn result(mut self) -> RunResult {
        while self.next().await.is_some() {}
        RunResult::from_events(&self.seen)
    }

    /// Folds `event` into the spans, the carrier and the measurements.
    fn observe(&mut self, event: &AgentEvent) {
        let now = self.tracing.clock.now();
        let (state, ops) = spans(&self.state, event, now);
        self.state = state;
        for op in &ops {
            self.apply(op);
        }
        let tracing = &self.tracing;
        if let Some(carrier) = self.carrier.as_ref().filter(|_| !ops.is_empty()) {
            // The open chat span, else the agent span: never a tool span, whose siblings run too.
            let chat = self.open.iter().find(|(key, _)| key.starts_with("chat:"));
            let current = chat.or_else(|| self.open.iter().find(|(key, _)| key == "agent"));
            carrier.set(
                current.map(|(_, span)| tracing.tracer.with_span(tracing.parent.as_ref(), span)),
            );
        }
        for measurement in
            self.metrics.as_mut().map(|fold| fold.fold(event, now)).unwrap_or_default()
        {
            match tracing.instruments.iter().find(|(name, _)| *name == measurement.name) {
                Some((_, Instrument::Histogram(each))) => {
                    each.record(measurement.value, &measurement.attributes)
                }
                Some((_, Instrument::Counter(each))) => {
                    each.add(measurement.value, &measurement.attributes)
                }
                None => {}
            }
        }
        self.ended |= matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. });
    }

    /// Applies one span operation to the caller's tracer, with explicit contexts only.
    fn apply(&mut self, op: &SpanOp) {
        let tracer = &self.tracing.tracer;
        let parent = self.tracing.parent.as_ref();
        if let OpKind::Start { name, client } = &op.op {
            let kind = if *client { SpanKind::Client } else { SpanKind::Internal };
            let agent = op.key == "agent";
            let context = if agent { parent } else { self.agent_context.as_ref().or(parent) };
            let span = tracer.start_span(name, kind, op.at, &op.attributes, context);
            if agent {
                self.agent_context = Some(tracer.with_span(parent, &span));
            }
            self.open.push((op.key.clone(), span));
            return;
        }
        let Some(index) = self.open.iter().position(|(key, _)| *key == op.key) else { return };
        let span = &mut self.open[index].1;
        span.set_attributes(&op.attributes);
        if let OpKind::End { failed } = op.op {
            if failed {
                span.set_error();
            }
            span.end(op.at);
            self.open.remove(index);
        }
    }
}

impl<R: Stream<Item = AgentEvent> + Unpin, T: Tracer> Stream for TracedRun<R, T> {
    type Item = AgentEvent;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<AgentEvent>> {
        let this = self.get_mut();
        if this.caller.as_mut().is_some_and(|fired| fired.poll_unpin(context).is_ready()) {
            this.caller = None;
            this.own.abort();
        }
        let next = this.inner.poll_next_unpin(context);
        if let Poll::Ready(Some(event)) = &next {
            this.observe(event);
            this.seen.push(event.clone());
        }
        next
    }
}

/// A run dropped after its start and before its end is aborted: the events the abort gives at once
/// are folded, so that every span ends; a run that gives none ends its spans as aborted. A run never
/// polled records nothing.
impl<R: Stream<Item = AgentEvent> + Unpin, T: Tracer> Drop for TracedRun<R, T> {
    fn drop(&mut self) {
        if self.ended || self.seen.is_empty() {
            return;
        }
        self.own.abort();
        let waker = noop_waker();
        let mut context = Context::from_waker(&waker);
        while let Poll::Ready(Some(event)) = self.inner.poll_next_unpin(&mut context) {
            self.observe(&event);
        }
        if !self.ended {
            self.observe(&AgentEvent::RunFinished {
                stop_reason: StopReason::Aborted,
                output: None,
            });
        }
    }
}
