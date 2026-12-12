// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/resume-a-run-from-the-clients-answers.test.ts
//!
//! Task: let a person answer in the page and the run go on. The `resume` hook reads the client's
//! answers, finds the stored run and checks who answers; lugos resumes what it gives.

mod support;

use futures::FutureExt;
use lugos_ag_ui::{
    AguiHandlerOptions, AguiPending, AguiPendingRequest, AguiRequestContext, AguiResume,
    AguiResumeEntry, AguiResumeStatus, AguiResumed, AguiStart, AguiStartContext, ReleaseFn,
    ResumeFn, agui_handler,
};
use lugos_core::{
    Agent, ApprovalAnswer, ApprovalRequest, Approvals, Budget, Effect, SerializedRunState, Tool,
    ToolContext,
};
use lugos_testing::{FakeModel, fake_model};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Heard, Script, Seen, Tasks, TestTool, agent_options, approved, client_run, done, paused, post,
    posted, push, read_text, recording, reply, respond, resume_body, run_body, scripted,
    scripted_with, seen, yield_now,
};

/// An editor whose `publish` tool waits for a person; the list holds who published.
fn editor(script: Script) -> (Agent<String>, Arc<FakeModel>, Seen<String>) {
    let published = Seen::default();
    let publishing = published.clone();
    let publish = TestTool::new("publish", Effect::Write, move |ctx: ToolContext<String>| {
        push(&publishing, ctx.context.as_ref().clone());
        done(json!({ "published": true }).into())
    });
    let options = agent_options(vec![Arc::new(publish) as Arc<dyn Tool<String>>]);
    let (agent, model) = scripted_with(script, Budget::new(4), options);
    (agent, model, published)
}

fn ask_to_publish(call_id: &str) -> Script {
    vec![reply(&[], &[(call_id, "publish", "{}")])]
}

/// The options of a handler over `agent`, whose approval store is `store` and whose hook is
/// `resume`.
fn options(
    tasks: &Tasks,
    agent: Agent<String>,
    store: &Heard,
    resume: ResumeFn<String>,
) -> AguiHandlerOptions<String> {
    let start = |_| done(AguiStart::new("Publish my draft.", "author".to_owned()).into());
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    (options.interrupts, options.resume) = (Some(recording(store)), Some(resume));
    options
}

/// The answer a resume entry carries. A cancelled entry is a denial; a resolved one reads the
/// page's payload, and anything but an explicit approval is a denial too.
fn answer_of(entry: &AguiResumeEntry) -> ApprovalAnswer {
    let denied =
        |reason: &str| ApprovalAnswer::Denied { reason: Some(reason.to_owned()), action: None };
    let answer = entry.payload.as_ref().map(|payload| &payload["answer"]);
    match entry.status {
        AguiResumeStatus::Cancelled => denied("cancelled"),
        _ if answer == Some(&json!("approved")) => {
            ApprovalAnswer::Approved { input: None, content: None }
        }
        _ => denied("declined by the reviewer"),
    }
}

/// The stored request and run that an entry of the body answers, if the application knows it.
fn stored(
    store: &Heard,
    ctx: &AguiRequestContext,
) -> Option<(AguiResumeEntry, ApprovalRequest, SerializedRunState)> {
    let entry = ctx.body.resume.iter().flatten().next()?;
    let (request, state) = paused(store);
    (entry.interrupt_id == request.request_id).then(|| (entry.clone(), request, state))
}

/// A hook that resumes what the entry answers, as `reviewer`, and refuses an unknown request.
fn reviewing(store: &Heard) -> ResumeFn<String> {
    let store = store.clone();
    Arc::new(move |ctx| {
        // A response the hook returns is sent as is: status, headers and body.
        let Some((entry, request, state)) = stored(&store, &ctx) else {
            let refused = respond(409, "This request is unknown or already answered.");
            return done(AguiResumed::Respond(refused));
        };
        let approvals = Approvals::from([(request.request_id, answer_of(&entry))]);
        // The resumed run never inherits start's context: the hook gives its own.
        done(AguiResume::new(state, approvals, "reviewer".to_owned()).into())
    })
}

/// given a run that paused on an approval, when the client sends its approval as a new AG-UI run,
/// then the resume hook gives the stored run and the approvals, the same lugos run goes on with its
/// tool call, and the stream ends with the answer; an unknown interrupt gets the hook's own 409 as
/// is
#[test]
fn an_approval_resumes_the_run() {
    let (tasks, store) = (Tasks::default(), Heard::default());
    let script = [ask_to_publish("call-1"), vec![reply(&["Published."], &[])]].concat();
    let (agent, _, published) = editor(script);
    let handle = agui_handler(options(&tasks, agent, &store, reviewing(&store)));

    let first = client_run(&tasks, &handle, &run_body("run-1"));
    let interrupts = first.last()["outcome"]["interrupts"].as_array().expect("interrupts");
    let [interrupt] = &interrupts[..] else { panic!("not one interrupt") };
    let id = interrupt["id"].as_str().expect("an id");
    assert!(seen(&published).is_empty());

    let second = client_run(&tasks, &handle, &resume_body("run-2", &[id]));

    // A new AG-UI run with the client's run id, over the same lugos run.
    assert_eq!(second.events[0]["runId"], "run-2");
    let run_id = paused(&store).1.run_id;
    assert_eq!(second.events[0]["metadata"], json!({ "lugos": { "runId": run_id } }));
    assert_eq!(second.events[1]["type"], "TOOL_CALL_RESULT");
    assert_eq!(second.events[1]["toolCallId"], "call-1");
    assert_eq!(second.last()["outcome"], json!({ "type": "success" }));
    assert_eq!(second.last()["result"], "Published.");
    assert_eq!(seen(&published), ["reviewer"]);
    // An unknown interrupt id is the application's to refuse, with its own response.
    let refused = tasks.block_on(post(&handle, &resume_body("run-3", &["request-unknown"])));
    assert_eq!(refused.status, 409);
    let text = tasks.block_on(read_text(refused.body));
    assert_eq!(text, "This request is unknown or already answered.");
}

/// given a run that paused on an approval, when the user cancels it in the page, then the tool does
/// not run, the model receives the denial with its reason, and the run ends with its answer
#[test]
fn a_cancelled_request_is_a_denial() {
    let (tasks, store) = (Tasks::default(), Heard::default());
    let script = [ask_to_publish("call-1"), vec![reply(&["I did not publish it."], &[])]].concat();
    let (agent, model, published) = editor(script);
    let handle = agui_handler(options(&tasks, agent, &store, reviewing(&store)));
    client_run(&tasks, &handle, &run_body("run-1"));
    let id = paused(&store).0.request_id;

    let mut body = run_body("run-2");
    body["resume"] = json!([{ "interruptId": id, "status": "cancelled" }]);
    let client = client_run(&tasks, &handle, &body);

    assert!(seen(&published).is_empty());
    let result = client.events.iter().find(|event| event["type"] == "TOOL_CALL_RESULT");
    let result = result.expect("a result");
    assert_eq!(result["toolCallId"], "call-1");
    assert!(result["content"].to_string().contains("cancelled"));
    assert!(json!(model.requests()[1].messages).to_string().contains("cancelled"));
    assert_eq!(client.last()["outcome"], json!({ "type": "success" }));
    assert_eq!(client.last()["result"], "I did not publish it.");
}

/// given a resumed run that pauses again, when it is served, then the interrupts hook receives the
/// request context of the resume, so the new request is bound to the user who answered
#[test]
fn a_second_pause_is_bound_to_who_resumed() {
    let (tasks, store) = (Tasks::default(), Heard::default());
    let script = [ask_to_publish("call-1"), ask_to_publish("call-2")].concat();
    let handle = agui_handler(options(&tasks, editor(script).0, &store, reviewing(&store)));
    let first = run_body("run-1");
    client_run(&tasks, &handle, &first);
    let second = resume_body("run-2", &[&paused(&store).0.request_id]);

    let client = client_run(&tasks, &handle, &second);

    assert_eq!(client.last()["outcome"]["type"], "interrupt");
    let [(_, asked), (_, resumed)] = &seen(&store)[..] else { panic!("not two pauses") };
    assert_eq!((&*asked.request, &*resumed.request), (&posted(&first), &posted(&second)));
    assert_eq!((&*asked.body.run_id, &*resumed.body.run_id), ("run-1", "run-2"));
    assert_eq!(json!(resumed.body.resume), second["resume"]);
}

/// given a resume hook that finds requests still waiting for another answer, when it returns them
/// as pending, then the client reads RUN_STARTED and an interrupt outcome listing them with their
/// expiry, and no model call is made
#[test]
fn a_request_may_wait_for_another_answer() {
    let (tasks, store) = (Tasks::default(), Heard::default());
    let (agent, model, _) = editor(ask_to_publish("call-1"));
    let recorded = store.clone();
    // A second reviewer must also approve: the request stays pending.
    let resume: ResumeFn<String> = Arc::new(move |ctx| {
        let found = stored(&recorded, &ctx);
        let run_id = found.as_ref().map(|(_, _, state)| state.run_id.clone());
        let pending = found.map(|(_, request, _)| AguiPendingRequest {
            request,
            expires_at: Some("2200-01-03T00:00:00.000Z".to_owned()),
        });
        done(AguiPending { pending: pending.into_iter().collect(), run_id }.into())
    });
    let handle = agui_handler(options(&tasks, agent, &store, resume));
    client_run(&tasks, &handle, &run_body("run-1"));
    let (request, state) = paused(&store);

    let client = client_run(&tasks, &handle, &resume_body("run-2", &[&request.request_id]));

    let expected = json!([
        {
            "type": "RUN_STARTED",
            "threadId": "t1",
            "runId": "run-2",
            "protocolVersion": "1.0",
            "metadata": { "lugos": { "runId": state.run_id } },
        },
        {
            "type": "RUN_FINISHED",
            "threadId": "t1",
            "runId": "run-2",
            "outcome": {
                "type": "interrupt",
                "interrupts": [{
                    "id": request.request_id,
                    "reason": "tool_approval",
                    "message": request.reason,
                    "toolCallId": "call-1",
                    "expiresAt": "2200-01-03T00:00:00.000Z",
                    "metadata": { "lugos": { "effect": "write" } },
                }],
            },
            // Nothing ran for this AG-UI run: its usage is zero.
            "usage": [{ "inputTokens": 0, "outputTokens": 0 }],
            "metadata": { "lugos": { "stopReason": "interrupted" } },
        },
    ]);
    assert_eq!(Value::from(client.events), expected);
    assert_eq!(model.requests().len(), 1);
}

/// given a resume that agent.run refuses, such as a per-run model with another id, when it is
/// served, then the handler awaits release before answering 500, still answers 500 when release
/// fails, and never calls release once the run started
#[test]
fn a_refused_resume_gives_its_claim_back() {
    let (tasks, store, log) = (Tasks::default(), Heard::default(), Seen::<String>::default());
    let (agent, _, _) = editor(ask_to_publish("call-1"));
    let opened = agui_handler(options(&tasks, agent.clone(), &store, reviewing(&store)));
    client_run(&tasks, &opened, &run_body("run-1"));
    let (request, _) = paused(&store);

    let send = |model: FakeModel, failing: bool| {
        let (store, log) = (store.clone(), log.clone());
        let (recorded, releasing, model) = (store.clone(), log.clone(), Arc::new(model));
        let resume: ResumeFn<String> = Arc::new(move |_| {
            let (request, state) = paused(&recorded);
            let mut resumed = AguiResume::new(state, approved(&request), "reviewer".to_owned());
            resumed.model = Some(model.clone());
            // `release` gives the claim on the stored run back, so the same answers can be resent.
            let log = releasing.clone();
            let release: ReleaseFn = Box::new(move || {
                async move {
                    yield_now().await;
                    push(&log, if failing { "release failed" } else { "released" }.to_owned());
                    if failing { Err("the store is down".into()) } else { Ok(()) }
                }
                .boxed()
            });
            resumed.release = Some(release);
            done(resumed.into())
        });
        let handle = agui_handler(options(&tasks, agent.clone(), &store, resume));
        let body = resume_body("run-2", &[&request.request_id]);
        let response = tasks.block_on(post(&handle, &body));
        push(&log, format!("answered {}", response.status));
        tasks.block_on(read_text(response.body))
    };

    send(fake_model(Vec::new()).with_id("other:model"), false);
    send(fake_model(Vec::new()).with_id("other:model"), true);
    let text = send(fake_model(vec![reply(&["Published."], &[])]), false);

    let expected = ["released", "answered 500", "release failed", "answered 500", "answered 200"];
    assert_eq!(seen(&log), expected);
    assert!(text.contains(r#""outcome":{"type":"success"}"#), "{text}");
}

/// given a handler without a resume hook, or a resume hook that throws, when a body with resume
/// entries comes in, then the client gets 400 or a generic 500 and nothing runs
#[test]
fn a_handler_that_cannot_resume() {
    let (tasks, starts) = (Tasks::default(), Seen::default());
    let (agent, model) = scripted(Vec::new(), Vec::new());
    let start = {
        let starts = starts.clone();
        move |ctx: AguiStartContext| {
            push(&starts, ctx.resuming);
            done(AguiStart::new("Publish.", ()).into())
        }
    };
    let options = || AguiHandlerOptions::new(agent.clone(), start.clone(), tasks.spawn());
    let body = resume_body("run-2", &["request-1"]);

    let no_resume = tasks.block_on(post(&agui_handler(options()), &body));
    let mut failing = options();
    failing.resume =
        Some(Arc::new(|_| async { Err("SECRET: the approval store is down".into()) }.boxed()));
    let failed = tasks.block_on(post(&agui_handler(failing), &body));

    assert_eq!((no_resume.status, failed.status), (400, 500));
    assert!(!tasks.block_on(read_text(failed.body)).contains("SECRET"));
    assert!(seen(&starts).is_empty());
    assert!(model.requests().is_empty());
}
