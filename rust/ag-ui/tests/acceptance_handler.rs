// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/handler.test.ts
//!
//! The full AG-UI handler (ADR 0006, section 4): FR-AG4, FR-AG6 and FR-AG10. An aborted model
//! call is one whose stream the run dropped (divergence D-3).

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_ag_ui::{
    AguiActivity, AguiHandlerOptions, AguiPending, AguiPendingRequest, AguiResume, AguiStart,
    RecordedInterrupts, agui_handler,
};
use lugos_core::{
    AbortController, Agent, AgentEvent, ApprovalRequest, Budget, Decision, Effect, Middleware,
    ModelPort, SerializedRunState, StopReason, Tool, ToolContext, define_agent,
};
use lugos_testing::fake_model;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use support::{
    Latch, Seen, SlowModel, Tasks, TestTool, agent_options, available, client_run, count,
    events_of, is, parse_frames, posted, publish, push, read_text, read_until, reply, requests_of,
    resume_body, run_body, scripted, scripted_with, seen, start, tool, types_of,
};

const INSTRUCTIONS: &str = "SENTINEL-instructions-0b7d";

/// A run interrupted by a tool needing approval and by a `before_tool` interrupt on a read tool.
fn tool_interrupts() -> Agent {
    let calls = [("call-publish", "publish", "{}"), ("call-lookup", "lookup", "{}")];
    let mut ask = Middleware::default();
    ask.before_tool = Some(Arc::new(|_, call| {
        let reason = "Check the lookup.".to_owned();
        let asks = call.name == "lookup";
        let decision = if asks { Decision::Interrupt { reason } } else { Decision::Proceed };
        future::ready(Ok(decision)).boxed()
    }));
    let mut options = agent_options(vec![publish(), tool("lookup", json!({ "ok": true }))]);
    options.instructions = Some(INSTRUCTIONS.to_owned());
    options.middleware = vec![ask];
    scripted_with(vec![reply(&["Publishing."], &calls)], Budget::new(5), options).0
}

/// A run interrupted by `before_model`.
fn model_interrupt() -> Agent {
    let mut ask = Middleware::default();
    ask.before_model = Some(Arc::new(|_| {
        let reason = "Check first.".to_owned();
        future::ready(Ok(Decision::Interrupt { reason })).boxed()
    }));
    let mut options = agent_options(Vec::new());
    options.instructions = Some(INSTRUCTIONS.to_owned());
    options.middleware = vec![ask];
    scripted_with(Vec::new(), Budget::new(5), options).0
}

fn expiry_of(index: usize) -> String {
    format!("2200-01-0{}T00:00:00.000Z", index + 2)
}

fn recorded_for(events: &[AgentEvent]) -> RecordedInterrupts {
    let requests = requests_of(events).into_iter().enumerate();
    requests.map(|(index, request)| (request.request_id, expiry_of(index))).collect()
}

/// One activity per interrupt event, nothing for the others.
fn approval_activity(event: &AgentEvent) -> Option<AguiActivity> {
    let AgentEvent::Interrupt { request, .. } = event else { return None };
    Some(AguiActivity {
        message_id: format!("approval-{}", request.request_id),
        activity_type: "lugos-approval".to_owned(),
        content: Map::from_iter([("requestId".to_owned(), json!(request.request_id))]),
        replace: Some(true),
    })
}

/// FR-AG4: given a run interrupted by an approval on a write tool and a beforeTool interrupt on a
/// read tool with a sentinel in its instructions, a run interrupted by beforeModel, a delayed
/// interrupts hook and an activity per interrupt, when they are served, then each run finishes with
/// one interrupt per request with its id, reason, message, expiry, tool call and effect, no frame
/// is written while the hook runs, the activities follow it before RUN_FINISHED, the sentinel is in
/// no frame and the client completes both streams
#[test]
fn fr_ag4_interrupts_are_recorded_before_they_are_announced() {
    for (agent, by_tool) in [(tool_interrupts(), true), (model_interrupt(), false)] {
        let tasks = Tasks::default();
        let (called, resolved): (Seen<AgentEvent>, Seen<AgentEvent>) = Default::default();
        let gate = Latch::new();
        let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
        options.activities = Some(Arc::new(approval_activity));
        let (calls, answers, opened) = (called.clone(), resolved.clone(), gate.clone());
        options.interrupts = Some(Arc::new(move |events, _| {
            calls.lock().expect("unpoisoned").extend(events.iter().cloned());
            let (answers, opened) = (answers.clone(), opened.clone());
            async move {
                opened.signal().fired().await;
                let recorded = recorded_for(&events);
                answers.lock().expect("unpoisoned").extend(events);
                Ok(recorded)
            }
            .boxed()
        }));
        let serve = agui_handler(options);
        let mut body = tasks.block_on(support::post(&serve, &run_body("r1"))).body;
        tasks.settle();
        let before = available(&mut body);
        assert!(!seen(&called).is_empty() && seen(&resolved).is_empty());
        assert!(!types_of(&before).contains(&"RUN_FINISHED"));
        assert_eq!(count(&before, "ACTIVITY_SNAPSHOT"), 0);
        tasks.settle();
        assert_eq!(available(&mut body), [] as [Value; 0], "a frame passed the waiting hook");
        gate.abort();
        let after = parse_frames(&tasks.block_on(read_text(body)));

        let requests = requests_of(&seen(&resolved));
        // The core asks `before_tool` before `needs_approval`, so the lookup's request comes first.
        let expected = if by_tool {
            json!([
                {
                    "id": requests[0].request_id,
                    "reason": "tool_approval",
                    "message": "Check the lookup.",
                    "toolCallId": "call-lookup",
                    "expiresAt": expiry_of(0),
                    "metadata": { "lugos": { "effect": "read" } },
                },
                {
                    "id": requests[1].request_id,
                    "reason": "tool_approval",
                    "message": requests[1].reason,
                    "toolCallId": "call-publish",
                    "expiresAt": expiry_of(1),
                    "metadata": { "lugos": { "effect": "write" } },
                },
            ])
        } else {
            json!([{
                "id": requests[0].request_id,
                "reason": "approval",
                "message": "Check first.",
                "expiresAt": expiry_of(0),
            }])
        };
        assert_eq!(Some(requests.len()), expected.as_array().map(Vec::len));
        let last = after.last().expect("a terminal event");
        assert_eq!((&last["threadId"], &last["runId"]), (&json!("t1"), &json!("r1")));
        assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": "interrupted" } }));
        assert_eq!(last["outcome"], json!({ "type": "interrupt", "interrupts": expected }));
        let activities = requests.iter().map(|request| {
            json!({
                "type": "ACTIVITY_SNAPSHOT",
                "messageId": format!("approval-{}", request.request_id),
                "activityType": "lugos-approval",
                "content": { "requestId": request.request_id },
                "replace": true,
            })
        });
        let shown = after.iter().filter(|event| event["type"] == "ACTIVITY_SNAPSHOT").cloned();
        assert_eq!(shown.collect::<Vec<_>>(), activities.collect::<Vec<_>>());
        assert!(!json!([before, after]).to_string().contains(INSTRUCTIONS));
        support::verify(&[before, after].concat());
    }
}

/// FR-AG6: given an activities function that returns an activity for one tool result and nothing
/// for other events, when the run is served, then exactly one ACTIVITY_SNAPSHOT with its fields
/// follows that tool result and the client completes
#[test]
fn fr_ag6_an_activity_follows_its_tool_result() {
    let script = || {
        let calls = [("call-1", "render", "{}"), ("call-2", "lookup", "{}")];
        vec![reply(&[], &calls), reply(&["Done."], &[])]
    };
    let content = json!({ "a2ui_operations": [{ "version": "1.0" }] });
    let surface = AguiActivity {
        message_id: "a2ui-surface-call-1".to_owned(),
        activity_type: "a2ui-surface".to_owned(),
        content: content.as_object().cloned().unwrap_or_default(),
        replace: Some(true),
    };
    let tasks = Tasks::default();
    let ok = || json!({ "ok": true });
    let (agent, _) = scripted(script(), vec![tool("render", ok()), tool("lookup", ok())]);
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    options.activities = Some(Arc::new(move |event| match event {
        AgentEvent::ToolResult { result } if result.call_id == "call-1" => Some(surface.clone()),
        _ => None,
    }));
    let client = client_run(&tasks, &agui_handler(options), &run_body("r1"));
    let shown = json!({
        "type": "ACTIVITY_SNAPSHOT",
        "messageId": "a2ui-surface-call-1",
        "activityType": "a2ui-surface",
        "content": content,
        "replace": true,
    });
    assert_eq!(count(&client.events, "ACTIVITY_SNAPSHOT"), 1);
    let result = client
        .events
        .iter()
        .position(|event| event["type"] == "TOOL_CALL_RESULT" && event["toolCallId"] == "call-1");
    assert_eq!(client.events[result.expect("the result") + 1], shown);
    assert_eq!(client.last()["type"], "RUN_FINISHED");
}

/// The request and the state of a run interrupted for approval on `publish`.
fn interrupted_publish() -> (ApprovalRequest, SerializedRunState) {
    let (agent, _) =
        scripted(vec![reply(&[], &[("call-publish", "publish", "{}")])], vec![publish()]);
    let found = events_of(&agent).into_iter().find_map(|event| match event {
        AgentEvent::Interrupt { request, state } => Some((request, *state)),
        _ => None,
    });
    found.expect("an interrupt")
}

type Waiting = Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>;

/// A handler that resumes the stored `publish` run with a per-run model and context; `on_tool`
/// runs inside the tool, `ran` gets its context and `ended` the run's stop reason.
fn resuming(
    tasks: &Tasks,
    stored: &(ApprovalRequest, SerializedRunState),
    model: &Arc<lugos_testing::FakeModel>,
    ran: &Seen<String>,
    ended: &Seen<StopReason>,
    on_tool: Waiting,
) -> lugos_ag_ui::Serve {
    let ran = ran.clone();
    let publish = TestTool::new("publish", Effect::Write, move |ctx: ToolContext<String>| {
        push(&ran, ctx.context.as_ref().clone());
        on_tool().map(|()| Ok(json!({ "published": true }).into())).boxed()
    });
    let options = agent_options(vec![Arc::new(publish) as Arc<dyn Tool<String>>]);
    let (agent, _) = scripted_with(Vec::new(), Budget::new(5), options);
    let unused =
        |_| future::ready(Ok(AguiStart::new("Question", "start".to_owned()).into())).boxed();
    let mut options = AguiHandlerOptions::new(agent, unused, tasks.spawn());
    let ((request, state), model, ended) = (stored.clone(), model.clone(), ended.clone());
    options.resume = Some(Arc::new(move |_| {
        let answers = json!({ request.request_id.clone(): { "answer": "approved" } });
        let answers = serde_json::from_value(answers).expect("approvals");
        let mut resumed = AguiResume::new(state.clone(), answers, "CONTEXT-MARKER".to_owned());
        resumed.model = Some(model.clone());
        future::ready(Ok(resumed.into())).boxed()
    }));
    options.activities = Some(Arc::new(move |event| {
        if let AgentEvent::RunFinished { stop_reason, .. } = event {
            push(&ended, *stop_reason);
        }
        None
    }));
    agui_handler(options)
}

/// FR-AG10: given stub resume hooks returning a stored run with a per-run model and context or
/// pending requests, and an interrupts hook waiting on a latch, when new runs are aborted by their
/// request or by cancelling their body, a resumed run is aborted both ways, and an interrupting run
/// is aborted while the hook waits, then the resumed run uses the per-run model and context and
/// reaches its end unaborted, the pending result streams its interrupts without a model call, the
/// new runs' model calls are aborted with no later call, and the hook runs to completion
#[test]
fn fr_ag10_leaving_aborts_a_new_run_and_never_a_resumed_one() {
    // New runs: aborted by the request's signal, then by dropping the body.
    for by_signal in [true, false] {
        let (tasks, model) = (Tasks::default(), SlowModel::default());
        let (dropped, calls) = (model.dropped.clone(), model.calls.clone());
        let model: Arc<dyn ModelPort> = Arc::new(model);
        let options = agent_options(vec![tool("lookup", json!("ran"))]);
        let agent: Agent = define_agent(model, Budget::new(5), options).expect("an agent");
        let serve = agui_handler(AguiHandlerOptions::new(agent, start, tasks.spawn()));
        let request = AbortController::new();
        let answering = serve(posted(&run_body("r1")), request.signal());
        let mut body = tasks.block_on(answering).body;
        tasks.block_on(read_until(&mut body, is("TEXT_MESSAGE_CONTENT")));
        assert!(!dropped.load(Ordering::SeqCst));
        if by_signal {
            request.abort();
            let events = parse_frames(&tasks.block_on(read_text(body)));
            let last = events.last().expect("a terminal event");
            assert_eq!(last["outcome"], json!({ "type": "cancelled" }));
            assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": "aborted" } }));
        } else {
            drop(body);
            tasks.settle();
        }
        assert!(dropped.load(Ordering::SeqCst), "the model call goes on");
        assert_eq!((*calls.lock().expect("unpoisoned"), tasks.open()), (1, 0));
    }

    // A resumed run: detached from its request and from its body.
    let stored = interrupted_publish();
    let (request, state) = &stored;
    let (tasks, aborter) = (Tasks::default(), AbortController::new());
    let model = Arc::new(fake_model(vec![reply(&["Published."], &[])]));
    let (ran, ended) = (Seen::default(), Seen::default());
    let (tool_started, gate) = (Latch::new(), Latch::new());
    let (started, opened) = (tool_started.clone(), gate.clone());
    let on_tool: Waiting = Arc::new(move || {
        started.abort();
        opened.signal().fired()
    });
    let serve = resuming(&tasks, &stored, &model, &ran, &ended, on_tool);
    let resumed = resume_body("r2", &[&request.request_id]);
    let mut body = tasks.block_on(serve(posted(&resumed), aborter.signal())).body;
    let first = tasks.block_on(read_until(&mut body, is("RUN_STARTED")));
    assert_eq!(first[0]["runId"], "r2");
    assert_eq!(first[0]["metadata"], json!({ "lugos": { "runId": state.run_id } }));
    tasks.block_on(tool_started.signal().fired());
    aborter.abort();
    drop(body);
    tasks.settle();
    assert!(seen(&ended).is_empty());
    gate.abort();
    tasks.settle();
    assert_eq!(seen(&ended), [StopReason::End]);
    assert_eq!(seen(&ran), ["CONTEXT-MARKER"]);
    assert_eq!((model.requests().len(), tasks.open()), (1, 0));

    // The same resume, read to its end by a client whose request is aborted while the tool runs.
    let (tasks, aborter) = (Tasks::default(), AbortController::new());
    let model = Arc::new(fake_model(vec![reply(&["Published."], &[])]));
    let leaving = aborter.clone();
    let on_tool: Waiting = Arc::new(move || {
        leaving.abort();
        support::yield_now().boxed()
    });
    let serve = resuming(&tasks, &stored, &model, &Seen::default(), &Seen::default(), on_tool);
    let resumed = resume_body("r3", &[&request.request_id]);
    let client = support::client_run_with(&tasks, &serve, &resumed, aborter.signal());
    assert_eq!(client.last()["outcome"], json!({ "type": "success" }));
    assert_eq!(model.requests().len(), 1);

    // Requests still pending: streamed as an interrupt outcome, and nothing runs.
    let (tasks, (idle, model)) = (Tasks::default(), scripted(Vec::new(), Vec::new()));
    let mut options = AguiHandlerOptions::new(idle, start, tasks.spawn());
    let pending = AguiPending {
        pending: vec![AguiPendingRequest {
            request: request.clone(),
            expires_at: Some(expiry_of(0)),
        }],
        run_id: Some(state.run_id.clone()),
    };
    options.resume = Some(Arc::new(move |_| future::ready(Ok(pending.clone().into())).boxed()));
    let body = resume_body("r4", &[&request.request_id]);
    let client = client_run(&tasks, &agui_handler(options), &body);
    assert_eq!(types_of(&client.events), ["RUN_STARTED", "RUN_FINISHED"]);
    assert_eq!(client.events[0]["runId"], "r4");
    assert_eq!(client.events[0]["metadata"], json!({ "lugos": { "runId": state.run_id } }));
    let expected = json!([{
        "id": request.request_id,
        "reason": "tool_approval",
        "message": request.reason,
        "toolCallId": "call-publish",
        "expiresAt": expiry_of(0),
        "metadata": { "lugos": { "effect": "write" } },
    }]);
    assert_eq!(client.last()["outcome"], json!({ "type": "interrupt", "interrupts": expected }));
    assert_eq!(client.last()["metadata"], json!({ "lugos": { "stopReason": "interrupted" } }));
    assert!(model.requests().is_empty());

    // A new run that interrupts, aborted while its interrupts hook waits.
    let (tasks, aborter) = (Tasks::default(), AbortController::new());
    let (hook, recorded): (Seen<&str>, _) = (Seen::default(), Latch::new());
    let script = vec![reply(&[], &[("call-publish", "publish", "{}")])];
    let mut options =
        AguiHandlerOptions::new(scripted(script, vec![publish()]).0, start, tasks.spawn());
    let (log, opened) = (hook.clone(), recorded.clone());
    options.interrupts = Some(Arc::new(move |events, _| {
        let (log, opened) = (log.clone(), opened.clone());
        async move {
            push(&log, "called");
            opened.signal().fired().await;
            push(&log, "completed");
            Ok(recorded_for(&events))
        }
        .boxed()
    }));
    let serve = agui_handler(options);
    let body = tasks.block_on(serve(posted(&run_body("r6")), aborter.signal())).body;
    tasks.settle();
    assert_eq!(seen(&hook), ["called"]);
    aborter.abort();
    tasks.settle();
    recorded.abort();
    let events = parse_frames(&tasks.block_on(read_text(body)));
    assert_eq!(seen(&hook), ["called", "completed"]);
    let outcome = &events.last().expect("a terminal event")["outcome"];
    assert_eq!(outcome["type"], "interrupt");
    assert_eq!(outcome["interrupts"][0]["expiresAt"], json!(expiry_of(0)));
}
