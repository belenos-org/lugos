// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What the handler serves, what its hooks see and what they return (ADR 0006, section 4; ADR
//! 0029, section 4).

use crate::domain::events::AguiEvent;
use crate::domain::input::AguiRunInput;
use crate::domain::mapping::RecordedInterrupts;
use futures::future::{self, BoxFuture};
use futures::stream::BoxStream;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortSignal, Agent, AgentEvent, ApprovalRequest, Approvals, BoxError, ConversationStore,
    HttpRequest, HttpResponse, LugosError, ModelPort, RunHandle, RunOptions, SavePort,
    SerializedRunState,
};
use serde_json::{Map, Value};
use std::sync::Arc;

/// Serves one HTTP request. The signal is for a server that knows its client left, or that shuts
/// down: it aborts a new run and leaves a resumed one alone. `AbortSignal::default()` never fires,
/// and dropping the response's body has the same effect.
pub type Serve =
    Arc<dyn Fn(HttpRequest, AbortSignal) -> BoxFuture<'static, HttpResponse> + Send + Sync>;
/// Runs a request's work to its end, whatever becomes of the request: `tokio::spawn` in most
/// applications.
pub type SpawnFn = Arc<dyn Fn(BoxFuture<'static, ()>) + Send + Sync>;
/// Decides whether and how a new run starts.
pub type StartFn<C> = Arc<
    dyn Fn(AguiStartContext) -> BoxFuture<'static, Result<AguiStarted<C>, BoxError>> + Send + Sync,
>;
/// Decides what a body with `resume` entries resumes.
pub type ResumeFn<C> = Arc<
    dyn Fn(AguiRequestContext) -> BoxFuture<'static, Result<AguiResumed<C>, BoxError>>
        + Send
        + Sync,
>;
/// Records the `interrupt` events of an interrupted run, and gives their expiry.
pub type InterruptsFn = Arc<
    dyn Fn(
            Vec<AgentEvent>,
            AguiRequestContext,
        ) -> BoxFuture<'static, Result<RecordedInterrupts, BoxError>>
        + Send
        + Sync,
>;
/// Turns an event into an activity, or into nothing.
pub type ActivitiesFn = Arc<dyn Fn(&AgentEvent) -> Option<AguiActivity> + Send + Sync>;
/// Gives up the claim on a stored run.
pub type ReleaseFn = Box<dyn FnOnce() -> BoxFuture<'static, Result<(), BoxError>> + Send>;

/// What `start`, `resume` and `interrupts` see: the request and its checked body.
#[derive(Debug, Clone)]
pub struct AguiRequestContext {
    /// The request.
    pub request: Arc<HttpRequest>,
    /// Its checked body.
    pub body: Arc<AguiRunInput>,
}

/// What `start` sees.
#[derive(Debug, Clone)]
pub struct AguiStartContext {
    /// The request.
    pub request: Arc<HttpRequest>,
    /// Its checked body.
    pub body: Arc<AguiRunInput>,
    /// Whether a `resume` hook calls it, for a resume.
    pub resuming: bool,
}

/// How a new run starts: begin with [`AguiStart::new`] and assign fields.
#[non_exhaustive]
pub struct AguiStart<C = ()> {
    /// The run's user message; without it, the request gets 400.
    pub input: Option<String>,
    /// The caller's own value, for tools and hooks.
    pub context: Arc<C>,
    /// Replaces the agent's model for this run; it must have the same id.
    pub model: Option<Arc<dyn ModelPort>>,
    /// The conversation the run loads and extends in the handler's store: the application's own
    /// id, never derived from the client's thread id alone.
    pub conversation_id: Option<String>,
    /// Makes the run durable.
    pub durable: Option<Arc<dyn SavePort>>,
}

impl<C> AguiStart<C> {
    /// A run on `input` with `context`, a value or an `Arc` of it.
    pub fn new(input: impl Into<String>, context: impl Into<Arc<C>>) -> Self {
        let (input, context) = (Some(input.into()), context.into());
        Self { input, context, model: None, conversation_id: None, durable: None }
    }
}

/// What `start` returns.
#[non_exhaustive]
pub enum AguiStarted<C = ()> {
    /// Start a run.
    Start(AguiStart<C>),
    /// Start nothing and send this response as is.
    Respond(HttpResponse),
}

impl<C> From<AguiStart<C>> for AguiStarted<C> {
    fn from(start: AguiStart<C>) -> Self {
        Self::Start(start)
    }
}

impl<C> From<HttpResponse> for AguiStarted<C> {
    fn from(response: HttpResponse) -> Self {
        Self::Respond(response)
    }
}

/// A stored run to resume: begin with [`AguiResume::new`] and assign fields.
#[non_exhaustive]
pub struct AguiResume<C = ()> {
    /// The run's state.
    pub resume: SerializedRunState,
    /// An answer for each of its requests.
    pub approvals: Approvals,
    /// The caller's own value, for tools and hooks; `start`'s is not inherited.
    pub context: Arc<C>,
    /// Replaces the agent's model for this run; it must have the same id.
    pub model: Option<Arc<dyn ModelPort>>,
    /// Gives up the claim on the stored run. The handler calls it when the agent refuses the
    /// resume, before answering 500, and after the run's terminal event when no work can have
    /// happened: the run failed right after it started, with only `usage` events between, and the
    /// resume approves no tool call. It never calls it otherwise, since an approved tool may have
    /// run before the first event. A failure changes nothing the client sees.
    pub release: Option<ReleaseFn>,
    /// The save port over the claimed run, which a durable run needs.
    pub durable: Option<Arc<dyn SavePort>>,
}

impl<C> AguiResume<C> {
    /// The resume of `resume` with `approvals` and `context`, a value or an `Arc` of it.
    pub fn new(
        resume: SerializedRunState,
        approvals: Approvals,
        context: impl Into<Arc<C>>,
    ) -> Self {
        let context = context.into();
        Self { resume, approvals, context, model: None, release: None, durable: None }
    }
}

/// A request still waiting for an answer, with its recorded expiry.
#[derive(Debug, Clone, PartialEq)]
pub struct AguiPendingRequest {
    /// The request.
    pub request: ApprovalRequest,
    /// When it expires.
    pub expires_at: Option<String>,
}

/// Requests still waiting for an answer: sent as an interrupt outcome, and nothing runs.
#[derive(Debug, Clone, PartialEq)]
pub struct AguiPending {
    /// The requests.
    pub pending: Vec<AguiPendingRequest>,
    /// The lugos run id of the requests, sent in `metadata.lugos.runId`.
    pub run_id: Option<String>,
}

/// The interrupt events of a durable run whose requests were never recorded: the handler records
/// them through `interrupts` and sends the interrupt outcome; nothing runs.
#[derive(Debug, Clone, PartialEq)]
pub struct AguiUnrecorded {
    /// The `interrupt` events.
    pub unrecorded: Vec<AgentEvent>,
    /// The lugos run id of the requests.
    pub run_id: String,
}

/// What `resume` returns.
#[non_exhaustive]
pub enum AguiResumed<C = ()> {
    /// Resume this run.
    Resume(AguiResume<C>),
    /// Some requests still wait for an answer.
    Pending(AguiPending),
    /// The requests were never recorded.
    Unrecorded(AguiUnrecorded),
    /// Resume nothing and send this response as is.
    Respond(HttpResponse),
}

impl<C> From<AguiResume<C>> for AguiResumed<C> {
    fn from(resume: AguiResume<C>) -> Self {
        Self::Resume(resume)
    }
}

impl<C> From<AguiPending> for AguiResumed<C> {
    fn from(pending: AguiPending) -> Self {
        Self::Pending(pending)
    }
}

impl<C> From<AguiUnrecorded> for AguiResumed<C> {
    fn from(unrecorded: AguiUnrecorded) -> Self {
        Self::Unrecorded(unrecorded)
    }
}

impl<C> From<HttpResponse> for AguiResumed<C> {
    fn from(response: HttpResponse) -> Self {
        Self::Respond(response)
    }
}

/// An `ACTIVITY_SNAPSHOT` to send after an event's own AG-UI events.
#[derive(Debug, Clone, PartialEq)]
pub struct AguiActivity {
    /// The activity message it describes.
    pub message_id: String,
    /// The kind of activity.
    pub activity_type: String,
    /// Its payload.
    pub content: Map<String, Value>,
    /// Whether it replaces the activity's content; `None` leaves the field out.
    pub replace: Option<bool>,
}

impl From<AguiActivity> for AguiEvent {
    fn from(activity: AguiActivity) -> Self {
        let AguiActivity { message_id, activity_type, content, replace } = activity;
        Self::ActivitySnapshot { message_id, activity_type, content, replace }
    }
}

/// A run the handler serves: its events, and the tool calls still running once it ended.
pub struct AguiRun {
    /// The run's events, in order.
    pub events: BoxStream<'static, AgentEvent>,
    /// What is left to drive after the events: [`RunHandle::residual`].
    pub residual: BoxFuture<'static, ()>,
}

impl AguiRun {
    /// A run that leaves no tool call behind.
    pub fn new(events: BoxStream<'static, AgentEvent>) -> Self {
        Self { events, residual: future::ready(()).boxed() }
    }
}

impl From<RunHandle> for AguiRun {
    fn from(mut handle: RunHandle) -> Self {
        let residual = handle.residual().boxed();
        Self { events: handle.boxed(), residual }
    }
}

/// What the handler asks of an agent. [`Agent`] is one; implement it over a wrapper, such as an
/// audited agent, to serve that.
pub trait RunnableAgent<C>: Send + Sync {
    /// The agent's name.
    fn name(&self) -> &str;

    /// Starts a run, as [`Agent::run`] does.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::run`].
    fn run(&self, input: String, options: RunOptions<C>) -> Result<AguiRun, LugosError>;

    /// Resumes an interrupted run, as [`Agent::resume`] does.
    ///
    /// # Errors
    ///
    /// The errors of [`Agent::resume`].
    fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions<C>,
    ) -> Result<AguiRun, LugosError>;
}

impl<C: Send + Sync + 'static> RunnableAgent<C> for Agent<C> {
    fn name(&self) -> &str {
        Agent::name(self)
    }

    fn run(&self, input: String, options: RunOptions<C>) -> Result<AguiRun, LugosError> {
        Agent::run(self, input, options).map(AguiRun::from)
    }

    fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions<C>,
    ) -> Result<AguiRun, LugosError> {
        Agent::resume(self, state, approvals, options).map(AguiRun::from)
    }
}

/// The options of [`agui_handler`](crate::agui_handler): start from [`AguiHandlerOptions::new`]
/// and assign fields.
#[non_exhaustive]
pub struct AguiHandlerOptions<C = ()> {
    /// The agent to serve.
    pub agent: Arc<dyn RunnableAgent<C>>,
    /// Decides whether and how a new run starts.
    pub start: StartFn<C>,
    /// Runs each request's work to its end.
    pub spawn: SpawnFn,
    /// Handles a body with `resume` entries; without it, such a body gets 400.
    pub resume: Option<ResumeFn<C>>,
    /// Records the requests of an interrupted run, with the request context of the AG-UI run that
    /// raised them; without it, or when it fails, the run ends with `RUN_ERROR`
    /// `interrupt_not_recorded`.
    pub interrupts: Option<InterruptsFn>,
    /// Attaches activities to events.
    pub activities: Option<ActivitiesFn>,
    /// Holds the conversations: a new run whose `start` gives a `conversation_id` loads and
    /// extends it; a resume extends the conversation of the run it resumes.
    pub conversations: Option<Arc<dyn ConversationStore>>,
}

impl<C> AguiHandlerOptions<C> {
    /// The options of a handler that serves `agent`, with every other option absent. `spawn` runs
    /// the work it is given until it ends: `|work| { tokio::spawn(work); }` under tokio.
    pub fn new(
        agent: impl RunnableAgent<C> + 'static,
        start: impl Fn(AguiStartContext) -> BoxFuture<'static, Result<AguiStarted<C>, BoxError>>
        + Send
        + Sync
        + 'static,
        spawn: impl Fn(BoxFuture<'static, ()>) + Send + Sync + 'static,
    ) -> Self {
        Self {
            agent: Arc::new(agent),
            start: Arc::new(start),
            spawn: Arc::new(spawn),
            resume: None,
            interrupts: None,
            activities: None,
            conversations: None,
        }
    }
}
