// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The approvals of the router (ADR 0006, section 5; ADR 0007, sections 3, 4 and 6): the hooks of
//! `agui_handler` over an approval desk. Answers are written only by a resume, after every check
//! passed; an elicitation is bound to the actor of the request that raised it.

use super::handler::refusal;
use super::options::{
    AguiPending, AguiPendingRequest, AguiRequestContext, AguiResume, AguiResumed, AguiStartContext,
    AguiStarted, AguiUnrecorded, InterruptsFn, ResumeFn, StartFn,
};
use crate::domain::input::AguiResumeEntry;
use crate::domain::mapping::RecordedInterrupts;
use crate::domain::resume::{PlannedAnswer, ResumePlan, iso_time, plan_resume, request_of};
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalWrite, BoxError, HttpRequest, HttpResponse,
    LugosError,
};
use lugos_hitl::{AnswerInput, AnswerOutcome, ApprovalDesk, RecordOptions, ResumeReadiness};
use std::collections::BTreeSet;
use std::sync::Arc;

/// Resolves the caller of a request.
pub type ActorFn =
    Arc<dyn Fn(Arc<HttpRequest>) -> BoxFuture<'static, Result<AguiActor, BoxError>> + Send + Sync>;
/// Decides whether an actor may give an answer to a request.
pub type CanAnswerFn = Arc<
    dyn Fn(String, ApprovalRecord, ApprovalAnswer) -> BoxFuture<'static, Result<bool, BoxError>>
        + Send
        + Sync,
>;
/// Gives the assignees and time to live of the requests of an interrupted run.
pub type AssignFn = Arc<
    dyn Fn(
            Vec<AgentEvent>,
            AguiAssignContext,
        ) -> BoxFuture<'static, Result<RecordOptions, BoxError>>
        + Send
        + Sync,
>;
/// Hears of a resume the router refused.
pub type OnRefusalFn =
    Arc<dyn Fn(AguiRefusal) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync>;

/// What `actor` returns.
pub enum AguiActor {
    /// The caller is this actor.
    Is(String),
    /// Nobody is resolved: send this response as is, for example a 401.
    Respond(HttpResponse),
}

impl From<String> for AguiActor {
    fn from(actor: String) -> Self {
        Self::Is(actor)
    }
}

impl From<HttpResponse> for AguiActor {
    fn from(response: HttpResponse) -> Self {
        Self::Respond(response)
    }
}

/// What `assign` sees besides the interrupts.
#[derive(Debug, Clone)]
pub struct AguiAssignContext {
    /// The request whose execution raised the interrupts.
    pub request: Arc<HttpRequest>,
    /// Its actor.
    pub actor: String,
}

/// A resume the router refused before the desk, as `on_refusal` sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AguiRefusal {
    /// The status of the answer: 400, 403, 404 or 409.
    pub status: u16,
    /// Who asked.
    pub actor: String,
    /// The run that the records read name, when they name exactly one.
    pub run_id: Option<String>,
    /// The ids the resume entries answer, in order.
    pub request_ids: Vec<String>,
}

/// What the router asks of an approval desk. [`ApprovalDesk`] is one; implement it over a wrapper,
/// such as an audited desk or one with a rule of your own, to serve through that.
pub trait AguiDesk: Send + Sync {
    /// The record of a request as read now, as [`ApprovalDesk::get`] gives it.
    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>>;

    /// The name of the agent that recorded the run, as [`ApprovalDesk::run_agent`] gives it.
    fn run_agent<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>>;

    /// Records the requests of an interrupted run, as [`ApprovalDesk::record`] does.
    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: &'a RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>>;

    /// Answers a request, as [`ApprovalDesk::answer`] does. An outcome other than `Ok` and
    /// `Expired` stops the resume before the run is claimed.
    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        input: AnswerInput,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>>;

    /// Claims a run of `agent` whose requests are all answered, as
    /// [`ApprovalDesk::resume_options`] does.
    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
        agent: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>>;

    /// Gives up the claim taken at `version`, as [`ApprovalDesk::release`] does.
    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>>;

    /// The pending requests of an assignee, as [`ApprovalDesk::queue`] lists them.
    fn queue<'a>(
        &'a self,
        assignee: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>>;
}

impl AguiDesk for ApprovalDesk {
    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        ApprovalDesk::get(self, request_id).boxed()
    }

    fn run_agent<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        ApprovalDesk::run_agent(self, run_id).boxed()
    }

    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: &'a RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>> {
        ApprovalDesk::record(self, events, options).boxed()
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        input: AnswerInput,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>> {
        ApprovalDesk::answer(self, request_id, input).boxed()
    }

    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
        agent: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>> {
        ApprovalDesk::resume_options(self, run_id, Some(agent)).boxed()
    }

    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>> {
        ApprovalDesk::release(self, run_id, version).boxed()
    }

    fn queue<'a>(
        &'a self,
        assignee: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        ApprovalDesk::queue(self, assignee).boxed()
    }
}

/// Who acts, who may answer, and who is assigned, for how long: the application's policy. Start
/// from [`AguiApprovals::new`] and assign the hooks. `actor`, `can_answer` and `assign` are
/// required: [`agui_router`](crate::agui_router) refuses approvals that miss one.
#[derive(Clone)]
#[non_exhaustive]
pub struct AguiApprovals {
    /// The approval desk: an [`ApprovalDesk`], or a wrapper of yours.
    pub desk: Arc<dyn AguiDesk>,
    /// Resolves the caller from the request, or gives a response (for example 401) sent as is; it
    /// runs before any lookup. When a run interrupts, it also resolves the asker from the request
    /// whose execution raised the interrupts; if it gives a response or fails, nothing is recorded
    /// and the run ends with `interrupt_not_recorded`.
    pub actor: Option<ActorFn>,
    /// Sees the actor, the record and the answer the actor would give: approved (with an `input`
    /// that edits the tool call, or an elicitation's `content`) or denied. Anything but `true`
    /// refuses the whole resume with 403, and a failure gives 500. An elicitation answered by
    /// anyone but its asker gets 403 before this is asked.
    pub can_answer: Option<CanAnswerFn>,
    /// Gives the assignees and time to live of an interrupted run's requests, from its interrupt
    /// events, the request that raised them and its actor. An elicitation is assigned to that actor
    /// alone, whatever this returns.
    pub assign: Option<AssignFn>,
    /// Awaited before each resume the router refuses before the desk: a record of another agent's
    /// run (404), entries that do not hold (400, 403, 404, 409) or a refusal by `can_answer` (403).
    /// If it fails, the answer is 500 and the desk is not called. Refusals the desk writes, the
    /// responses of `actor` and `start` and a failing `can_answer` are not reported.
    pub on_refusal: Option<OnRefusalFn>,
}

impl AguiApprovals {
    /// Approvals over `desk`, whose hooks are still to assign.
    pub fn new(desk: Arc<dyn AguiDesk>) -> Self {
        Self { desk, actor: None, can_answer: None, assign: None, on_refusal: None }
    }

    /// The hooks, or an error naming the missing one: approvals fail closed.
    pub(super) fn checked(self) -> Result<Hooks, LugosError> {
        let Self { desk, actor, can_answer, assign, on_refusal } = self;
        Ok(Hooks {
            desk,
            actor: actor.ok_or_else(|| missing("actor"))?,
            can_answer: can_answer.ok_or_else(|| missing("can_answer"))?,
            assign: assign.ok_or_else(|| missing("assign"))?,
            on_refusal,
        })
    }
}

fn missing(hook: &str) -> LugosError {
    LugosError::config(format!("lugos: approvals.{hook} is required."))
}

/// Approvals whose required hooks are all there.
#[derive(Clone)]
pub(super) struct Hooks {
    pub(super) desk: Arc<dyn AguiDesk>,
    pub(super) actor: ActorFn,
    can_answer: CanAnswerFn,
    assign: AssignFn,
    on_refusal: Option<OnRefusalFn>,
}

/// A refusal of the router: a status and its fixed text.
pub(super) fn refuse(status: u16) -> HttpResponse {
    let text = match status {
        400 => "The resume entries are not valid.",
        403 => "The actor may not answer these requests.",
        404 => "The request or its run is unknown.",
        409 => "The requests were already answered or resumed.",
        _ => "The request could not be completed.",
    };
    refusal(status, text)
}

/// The resumes of the agent named `agent`.
struct Resumer<C> {
    agent: String,
    start: StartFn<C>,
    hooks: Hooks,
}

/// The `resume` hook of the handler of the agent named `agent`: the resume order of ADR 0006,
/// section 5. The handler runs it inside the caller's `spawn`, so that no client can leave between
/// a recorded answer and the claim (ADR 0029, section 4).
pub(super) fn resumer<C: Send + Sync + 'static>(
    agent: String,
    start: StartFn<C>,
    hooks: Hooks,
) -> ResumeFn<C> {
    let resumer = Arc::new(Resumer { agent, start, hooks });
    Arc::new(move |ctx| {
        let resumer = Arc::clone(&resumer);
        async move { resumer.resume(ctx).await }.boxed()
    })
}

impl<C: Send + Sync + 'static> Resumer<C> {
    /// The answers to write, or the status of a refusal before the desk. A run that another agent
    /// recorded reads as unknown before any other check, so this route reveals nothing about it,
    /// and it stays resumable on its own route.
    async fn plan(
        &self,
        entries: &[AguiResumeEntry],
        records: Vec<Option<ApprovalRecord>>,
        run_ids: &BTreeSet<String>,
        actor: &str,
    ) -> Result<Result<ResumePlan, u16>, BoxError> {
        for run_id in run_ids {
            if self.hooks.desk.run_agent(run_id).await?.as_ref() != Some(&self.agent) {
                return Ok(Err(404));
            }
        }
        let plan = match plan_resume(entries, records, actor) {
            Ok(plan) => plan,
            Err(status) => return Ok(Err(status)),
        };
        for PlannedAnswer { record, answer } in &plan.answers {
            let asked = (self.hooks.can_answer)(actor.to_owned(), record.clone(), answer.clone());
            if !asked.await? {
                return Ok(Err(403));
            }
        }
        Ok(Ok(plan))
    }

    async fn resume(&self, ctx: AguiRequestContext) -> Result<AguiResumed<C>, BoxError> {
        let AguiRequestContext { request, body } = ctx;
        let Hooks { desk, actor, on_refusal, .. } = &self.hooks;
        let actor = match actor(Arc::clone(&request)).await? {
            AguiActor::Is(actor) => actor,
            AguiActor::Respond(response) => return Ok(response.into()),
        };
        let entries = body.resume.as_deref().unwrap_or_default();
        let mut records = Vec::with_capacity(entries.len());
        for entry in entries {
            records.push(desk.get(&entry.interrupt_id).await?);
        }
        let run_ids: BTreeSet<String> =
            records.iter().flatten().map(|record| record.run_id.clone()).collect();
        let ResumePlan { run_id, answers } =
            match self.plan(entries, records, &run_ids, &actor).await? {
                Ok(plan) => plan,
                Err(status) => {
                    if let Some(on_refusal) = on_refusal {
                        let request_ids = entries.iter().map(|entry| entry.interrupt_id.clone());
                        let request_ids = request_ids.collect();
                        let run_id = run_ids.first().filter(|_| run_ids.len() == 1).cloned();
                        on_refusal(AguiRefusal { status, actor, run_id, request_ids }).await?;
                    }
                    return Ok(refuse(status).into());
                }
            };
        let start = (self.start)(AguiStartContext { request, body, resuming: true });
        let start = match start.await? {
            AguiStarted::Start(start) => start,
            AguiStarted::Respond(response) => return Ok(response.into()),
        };
        for PlannedAnswer { record, answer } in answers {
            let input = AnswerInput { actor: actor.clone(), answer };
            let status = match desk.answer(&record.request_id, input).await? {
                // An expired request resumes as denied (`expired`).
                AnswerOutcome::Ok { .. } | AnswerOutcome::Expired { .. } => continue,
                AnswerOutcome::Conflict { .. } => 409,
                AnswerOutcome::Missing => 404,
                AnswerOutcome::Invalid => 400,
                AnswerOutcome::Forbidden => 403,
            };
            return Ok(refuse(status).into());
        }
        Ok(match desk.resume_options(&run_id, &self.agent).await? {
            ResumeReadiness::Ready { resume, approvals, version, durable } => {
                let mut resumed = AguiResume::new(resume, approvals, start.context);
                let desk = Arc::clone(desk);
                resumed.release = Some(Box::new(move || {
                    async move { desk.release(&run_id, version).await }.boxed()
                }));
                (resumed.model, resumed.durable) = (start.model, durable);
                resumed.into()
            }
            ResumeReadiness::Pending { pending } => {
                let pending = pending.iter().map(|record| AguiPendingRequest {
                    request: request_of(record),
                    expires_at: Some(expiry_of(record)),
                });
                AguiPending { pending: pending.collect(), run_id: Some(run_id) }.into()
            }
            // Interrupts saved but never recorded go through `interrupts` again: the asker is this
            // actor.
            ResumeReadiness::Unrecorded { requests } => {
                AguiUnrecorded { unrecorded: requests, run_id }.into()
            }
            ResumeReadiness::Missing => refuse(404).into(),
            // A live lease, or a run that ended.
            _ => refuse(409).into(),
        })
    }
}

fn expiry_of(record: &ApprovalRecord) -> String {
    iso_time(i64::try_from(record.expires_at).unwrap_or(i64::MAX))
}

/// The `interrupts` hook of the handler: resolves the asker from the request that raised the
/// interrupts, records the requests, and gives their expiries. Without an asker it fails, so that
/// nothing is recorded and the handler ends the run with `interrupt_not_recorded`.
pub(super) fn recorder(hooks: Hooks) -> InterruptsFn {
    Arc::new(move |events, ctx| {
        let Hooks { desk, actor, assign, .. } = hooks.clone();
        async move {
            let AguiActor::Is(actor) = actor(Arc::clone(&ctx.request)).await? else {
                return Err("the asker is not resolved".into());
            };
            let context = AguiAssignContext { request: ctx.request, actor: actor.clone() };
            let mut options = assign(events.clone(), context).await?;
            options.asker = Some(actor);
            let writes = desk.record(&events, &options).await?;
            let recorded = writes.into_iter().map(|write| {
                let (ApprovalWrite::Ok(record) | ApprovalWrite::Conflict(record)) = write;
                let expires_at = expiry_of(&record);
                (record.request_id, expires_at)
            });
            Ok(recorded.collect::<RecordedInterrupts>())
        }
        .boxed()
    })
}
