// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The framework-neutral AG-UI handler (ADR 0006, section 4; ADR 0029, section 4): refusals
//! before the run are HTTP statuses with no stream; once the run starts, everything is an event.
//!
//! A request's whole work, the hooks, the claim and the run included, is one future given to the
//! caller's `spawn` at once. It sends the response through a oneshot and its frames through an
//! unbounded channel, so it never waits for a reader: dropping the response, or never reading it,
//! stops no resumed run. The response body only reads that channel.

use super::options::{
    AguiHandlerOptions, AguiRequestContext, AguiResume, AguiResumed, AguiRun, AguiStartContext,
    AguiStarted, AguiUnrecorded, ReleaseFn, Serve,
};
use crate::domain::events::AguiEvent;
use crate::domain::framing::sse_frame;
use crate::domain::input::read_run_input;
use crate::domain::mapping::{Mapping, RecordedInterrupts, pending_events};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use futures::channel::oneshot;
use futures::future::{self, FutureExt};
use futures::stream::{self, Stream, StreamExt};
use lugos_core::{
    AbortController, AbortSignal, AgentEvent, ApprovalAnswer, BoxError, Conversation, HttpRequest,
    HttpResponse, RunOptions, SerializableError, StopReason,
};
use std::pin::Pin;
use std::sync::{Arc, Weak};
use std::task::{Context, Poll};

/// A response whose body is one text.
pub(super) fn answer(status: u16, headers: &[(&str, &str)], body: Vec<u8>) -> HttpResponse {
    let headers = headers.iter().map(|&(name, value)| (name.to_owned(), value.to_owned()));
    let body = stream::iter([Ok::<_, BoxError>(body)]).boxed();
    HttpResponse { status, headers: headers.collect(), body }
}

/// A refusal before the run: a status and a fixed text, never an event stream.
pub(super) fn refusal(status: u16, text: &str) -> HttpResponse {
    answer(status, &[("content-type", "text/plain; charset=utf-8")], text.as_bytes().to_vec())
}

fn could_not_start<E>(_: E) -> HttpResponse {
    refusal(500, "The run could not start.")
}

const SSE: [(&str, &str); 2] =
    [("content-type", "text/event-stream"), ("cache-control", "no-cache")];

/// Whether the body is declared `application/json`. A browser sends any other type that a page may
/// set without a CORS preflight, so the check keeps another site from posting a run with the
/// user's cookies (ADR 0006, amendment 2026-12-12).
fn is_json(request: &HttpRequest) -> bool {
    let named = |(name, _): &&(String, String)| name.eq_ignore_ascii_case("content-type");
    // Several headers of one name read as one list, as `Headers.get` gives them.
    let sent: Vec<&str> =
        request.headers.iter().filter(named).map(|(_, value)| value.as_str()).collect();
    let sent = sent.join(", ");
    let media_type = sent.split(';').next().unwrap_or_default();
    media_type.trim().eq_ignore_ascii_case("application/json")
}

/// A run about to be served.
struct Served {
    run: AguiRun,
    ctx: AguiRequestContext,
    /// Aborts a new run; a resumed run is detached and has none.
    abort: Option<Arc<AbortController>>,
    /// Gives up the claim of a resumed run that approves no tool call.
    release: Option<ReleaseFn>,
}

/// Starts what the request asks for, or gives the response to send when no run follows.
async fn admit<C: Send + Sync + 'static>(
    options: &AguiHandlerOptions<C>,
    request: HttpRequest,
) -> Result<Served, HttpResponse> {
    if !is_json(&request) {
        return Err(refusal(415, "The content type must be application/json."));
    }
    let body = read_run_input(&request.body)
        .ok_or_else(|| refusal(400, "The body is not a valid RunAgentInput."))?;
    let resuming = body.resume.as_ref().is_some_and(|entries| !entries.is_empty());
    let ctx = AguiRequestContext { request: Arc::new(request), body: Arc::new(body) };
    if !resuming {
        return start(options, ctx).await;
    }
    let hook = options
        .resume
        .as_ref()
        .ok_or_else(|| refusal(400, "This endpoint does not resume runs."))?;
    match hook(ctx.clone()).await.map_err(could_not_start)? {
        AguiResumed::Respond(response) => Err(response),
        AguiResumed::Pending(pending) => {
            let requests = pending.pending.into_iter().map(|each| (each.request, each.expires_at));
            let (thread_id, run_id) = (&ctx.body.thread_id, &ctx.body.run_id);
            let events = pending_events(thread_id, run_id, requests, pending.run_id.as_ref());
            Err(answer(200, &SSE, events.iter().flat_map(sse_frame).collect()))
        }
        AguiResumed::Unrecorded(unrecorded) => {
            let run = replayed(options.agent.name(), unrecorded);
            Ok(Served { run, ctx, abort: None, release: None })
        }
        AguiResumed::Resume(resumed) => resume(options, ctx, resumed).await,
    }
}

async fn start<C: Send + Sync + 'static>(
    options: &AguiHandlerOptions<C>,
    ctx: AguiRequestContext,
) -> Result<Served, HttpResponse> {
    let (request, body) = (Arc::clone(&ctx.request), Arc::clone(&ctx.body));
    let asked = (options.start)(AguiStartContext { request, body, resuming: false });
    let start = match asked.await.map_err(could_not_start)? {
        AguiStarted::Start(start) => start,
        AguiStarted::Respond(response) => return Err(response),
    };
    let input = start.input.ok_or_else(|| refusal(400, "The request gives no input to run."))?;
    let abort = Arc::new(AbortController::new());
    let mut run = RunOptions::shared(start.context);
    (run.signal, run.model, run.durable) = (Some(abort.signal()), start.model, start.durable);
    let named = options.conversations.clone().zip(start.conversation_id);
    run.conversation = named.map(|(store, id)| Conversation::new(store, Some(id)));
    let run = options.agent.run(input, run).map_err(could_not_start)?;
    Ok(Served { run, ctx, abort: Some(abort), release: None })
}

async fn resume<C: Send + Sync + 'static>(
    options: &AguiHandlerOptions<C>,
    ctx: AguiRequestContext,
    resumed: AguiResume<C>,
) -> Result<Served, HttpResponse> {
    let AguiResume { resume, approvals, context, model, release, durable } = resumed;
    // An approved tool call runs before the run's first event, so its claim is never given back.
    // An approved answer counts unless it answers a request with no tool call.
    let approves_tool = approvals.iter().any(|(id, answer)| {
        let without_call = resume.approvals.iter().any(|r| r.request_id == *id && r.call.is_none());
        matches!(answer, ApprovalAnswer::Approved { .. }) && !without_call
    });
    let mut run = RunOptions::shared(context);
    (run.model, run.durable) = (model, durable);
    // A resume never gets a conversation id: it extends the one its stored run carries.
    run.conversation = options.conversations.clone().map(|store| Conversation::new(store, None));
    match options.agent.resume(&resume, approvals, run) {
        Ok(run) => {
            Ok(Served { run, ctx, abort: None, release: release.filter(|_| !approves_tool) })
        }
        Err(error) => {
            give_back(release).await;
            Err(could_not_start(error))
        }
    }
}

/// Gives up the claim on a stored run; a failure leaves it claimed, and the answer still goes.
async fn give_back(release: Option<ReleaseFn>) {
    if let Some(release) = release {
        release().await.ok();
    }
}

/// Unrecorded interrupt events, replayed as the run that raised them ends: nothing runs.
fn replayed(agent: &str, unrecorded: AguiUnrecorded) -> AguiRun {
    let AguiUnrecorded { unrecorded, run_id } = unrecorded;
    let started = AgentEvent::RunStarted { run_id, agent: agent.to_owned(), model: None };
    let ended = AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, output: None };
    AguiRun::new(
        stream::iter([started])
            .chain(stream::iter(unrecorded))
            .chain(stream::iter([ended]))
            .boxed(),
    )
}

/// Maps the run's events and writes their frames, then closes the body. The run is consumed to its
/// end even when nobody reads any more: the frames are then dropped. Interrupts are announced, with
/// their activities, only once the `interrupts` hook recorded them.
async fn pump<C>(
    options: &AguiHandlerOptions<C>,
    ctx: AguiRequestContext,
    mut events: stream::BoxStream<'static, AgentEvent>,
    mut abort: Option<Arc<AbortController>>,
    release: Option<ReleaseFn>,
    frames: UnboundedSender<Vec<u8>>,
) {
    let mut mapping = Mapping::new(&ctx.body.thread_id, &ctx.body.run_id);
    let (mut asked, mut held) = (Vec::new(), Vec::new());
    // Whether the run only started, then whether it failed right there: no work can have happened.
    let (mut only_started, mut refused) = (false, false);
    while let Some(mut event) = events.next().await {
        if mapping.ended {
            continue; // A durable run still writes its end.
        }
        refused = only_started && matches!(event, AgentEvent::RunError { .. });
        only_started = match event {
            AgentEvent::RunStarted { .. } => true,
            AgentEvent::Usage { .. } => only_started,
            _ => false,
        };
        let activity = options.activities.as_ref().and_then(|activities| activities(&event));
        let mut last: Vec<AguiEvent> = activity.map(AguiEvent::from).into_iter().collect();
        let mut recorded = RecordedInterrupts::new();
        if matches!(event, AgentEvent::Interrupt { .. }) {
            asked.push(event.clone());
            held.append(&mut last);
        } else if let AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, .. } = event {
            let answer = match &options.interrupts {
                Some(record) => record(std::mem::take(&mut asked), ctx.clone()).await.ok(),
                None => None,
            };
            if let Some(answer) = answer {
                recorded = answer;
                held.append(&mut last);
                last = std::mem::take(&mut held);
            } else {
                // An interrupt that nobody recorded cannot be resumed: it must not look resumable.
                event = not_recorded();
                last.clear();
            }
        }
        let mut mapped = mapping.map(&event, &recorded);
        // An activity follows its event's frames, except a terminal frame, which stays last.
        let at = mapped.len() - usize::from(mapping.ended);
        mapped.splice(at..at, last);
        if mapping.ended {
            drop(abort.take()); // The run ended: a client that leaves now stops nothing.
        }
        for event in &mapped {
            frames.unbounded_send(sse_frame(event)).ok();
        }
    }
    if refused {
        give_back(release).await;
    }
}

fn not_recorded() -> AgentEvent {
    let code = "interrupt_not_recorded".to_owned();
    let (name, message) = ("LugosError".to_owned(), code.clone());
    AgentEvent::RunError { error: SerializableError { name, message, code: Some(code) } }
}

/// The body of a streamed response: it reads the frames and runs nothing. Dropping it before the
/// run ended aborts a new run.
struct Frames {
    frames: UnboundedReceiver<Vec<u8>>,
    abort: Weak<AbortController>,
}

impl Stream for Frames {
    type Item = Result<Vec<u8>, BoxError>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.frames.poll_next_unpin(context).map(|frame| frame.map(Ok))
    }
}

impl Drop for Frames {
    fn drop(&mut self) {
        abort(&self.abort);
    }
}

fn abort(run: &Weak<AbortController>) {
    if let Some(run) = run.upgrade() {
        run.abort();
    }
}

/// One request's whole work.
async fn serve<C: Send + Sync + 'static>(
    options: Arc<AguiHandlerOptions<C>>,
    request: HttpRequest,
    signal: AbortSignal,
    reply: oneshot::Sender<HttpResponse>,
) {
    let served = match admit(&options, request).await {
        Ok(served) => served,
        Err(response) => {
            reply.send(response).ok();
            return;
        }
    };
    let Served { run, ctx, abort: controller, release } = served;
    let left = controller.as_ref().map(Arc::downgrade).unwrap_or_default();
    let (writer, frames) = unbounded();
    let mut response = answer(200, &SSE, Vec::new());
    response.body = Frames { frames, abort: left.clone() }.boxed();
    // A request nobody waits for any more drops its response here, which aborts a new run.
    reply.send(response).ok();
    let leaving = signal.fired().then(|()| {
        abort(&left);
        future::pending::<()>()
    });
    let pump = pump(&options, ctx, run.events, controller, release, writer);
    future::select(leaving.boxed(), pump.boxed()).await;
    // The tool calls still running see the abort, if any, and finish.
    run.residual.await;
}

/// Serves an agent over AG-UI: a request whose body is a `RunAgentInput` gets the run's events as
/// Server-Sent Events. A content type other than `application/json` gets 415, an invalid body 400;
/// a hook's response is sent as is; a hook that fails gets 500 with a generic text.
///
/// - A new run is aborted when the client leaves before its end: the response or its body is
///   dropped, or the signal fires.
/// - A resumed run is detached: it goes on to its end whatever the client does, since an approved
///   tool must not be left half done once its run was claimed.
/// - The tool calls still running when a run ends are driven to their end.
///
/// The work runs in the options' `spawn` from the call on, not in the returned future nor in the
/// response's body. Waiting for it at shutdown is the caller's, through what `spawn` tracks.
pub fn agui_handler<C: Send + Sync + 'static>(options: AguiHandlerOptions<C>) -> Serve {
    let options = Arc::new(options);
    Arc::new(move |request, signal| {
        let (reply, response) = oneshot::channel();
        (options.spawn)(serve(Arc::clone(&options), request, signal, reply).boxed());
        // A work that was dropped or that panicked answers nothing.
        response.map(|sent| sent.unwrap_or_else(could_not_start)).boxed()
    })
}
