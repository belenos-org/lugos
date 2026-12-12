// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/durable.test.ts
//!
//! Durable runs over AG-UI (ADR 0008, section 8): FR-DU4, with save port doubles, never a run
//! store.

mod support;

use futures::{FutureExt, future};
use lugos_ag_ui::{
    AguiHandlerOptions, AguiRequestContext, AguiResume, AguiStart, AguiStartContext, AguiStarted,
    AguiUnrecorded, agui_handler,
};
use lugos_core::{AgentEvent, Approvals, Effect, JournalEntry, OutcomeUnknown, ToolContext};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    EXPIRES_AT, Heard, SavePortDouble, Seen, Tasks, TestTool, client_run, parse_frames, post, push,
    recording, reply, run_body, scripted, seen,
};

/// FR-DU4: given aguiHandler with a start returning a save port double as durable; a resume hook
/// returning another double, then { unrecorded: events, runId }; a run that interrupts with an
/// unknown-outcome request; a start that also returns a durable when resuming, when the client runs
/// a new run, resumes the interrupted one, then sends a resume answered unrecorded, then the first
/// double's created save comes before the RUN_STARTED frame is written; the unknown-outcome run
/// ends with RUN_FINISHED outcome interrupt and one interrupt { id: requestId, reason:
/// 'outcome_unknown', message, toolCallId } with metadata.lugos.effect: 'write' and
/// metadata.lugos.idempotencyKey equal to the key; the resumed run saves through the resume's
/// double, never start's; on unrecorded, the interrupts hook receives those events and the request
/// context, the stream ends with the interrupt outcome listing them, and no model call is made;
/// each event passes the schema; the client completes the streams
#[test]
fn fr_du4_a_durable_run_is_saved_recovered_and_recorded_again() {
    let (tasks, executed) = (Tasks::default(), Seen::<String>::default());
    let ran = executed.clone();
    let publish = TestTool::new("publish", Effect::Write, move |ctx: ToolContext| {
        push(&ran, ctx.idempotency_key);
        future::ready(Ok(json!({ "published": true }).into())).boxed()
    });
    let script =
        vec![reply(&[], &[("call-publish", "publish", "{}")]), reply(&["Published."], &[])];
    let (agent, model) = scripted(script, vec![Arc::new(publish.unapproved())]);
    let log: Seen<String> = Seen::default();
    let first = SavePortDouble::new("first", &log);
    let starts: Seen<bool> = Seen::default();
    let start = {
        let (starts, first) = (starts.clone(), first.clone());
        move |ctx: AguiStartContext| {
            push(&starts, ctx.resuming);
            let mut start = AguiStart::new("Publish it.", ());
            start.durable = Some(first.clone());
            future::ready(Ok(AguiStarted::Start(start))).boxed()
        }
    };
    let heard = Heard::default();
    let options = || {
        let mut options = AguiHandlerOptions::new(agent.clone(), start.clone(), tasks.spawn());
        options.interrupts = Some(recording(&heard));
        options
    };

    // A new durable run: its first save point is applied before anything is streamed. The body's
    // reader logs each frame as it passes, beside the double's saves.
    let response = tasks.block_on(post(&agui_handler(options()), &run_body("r1")));
    assert_eq!(response.status, 200);
    let frames = log.clone();
    let mut body = response.body;
    let created = tasks.block_on(async move {
        let mut events: Vec<Value> = Vec::new();
        while let Some(chunk) = futures::StreamExt::next(&mut body).await {
            let text = String::from_utf8(chunk.expect("a chunk")).expect("UTF-8");
            for event in parse_frames(&text) {
                push(&frames, event["type"].as_str().expect("a type").to_owned());
                events.push(event);
            }
        }
        events
    });
    support::verify(&created);
    // A frame written before the created save was answered would pass during the double's wait.
    let logged = seen(&log);
    assert_eq!(logged[..2], ["first:created", "first:created:done"]);
    let frame = logged.iter().find(|entry| !entry.starts_with("first:"));
    assert_eq!(frame.map(String::as_str), Some("RUN_STARTED"));
    assert_eq!(created.last().map(|last| &last["outcome"]["type"]), Some(&json!("success")));
    assert_eq!(seen(&executed).len(), 1);
    assert!(created[0]["metadata"]["lugos"]["runId"].is_string());

    // The store as a process that died after publish's begin would have left it.
    let (checkpoint, key) = (first.state("reply"), first.begun());
    let journal = vec![JournalEntry { key: key.clone(), attempt: None, outcome: None }];
    let first_saves = first.points().len();

    // The resume recovers it: start, asked when resuming, also gives a durable, never used.
    let second = SavePortDouble::with_journal("second", &log, journal);
    let mut recovering = options();
    recovering.resume = {
        let (start, second) = (start.clone(), second.clone());
        Some(Arc::new(move |ctx: AguiRequestContext| {
            let asked =
                start(AguiStartContext { request: ctx.request, body: ctx.body, resuming: true });
            let (state, second) = (checkpoint.clone(), second.clone());
            async move {
                let AguiStarted::Start(started) = asked.await? else { panic!("start refused") };
                let mut resumed = AguiResume::new(state, Approvals::new(), started.context);
                resumed.durable = Some(second);
                Ok(resumed.into())
            }
            .boxed()
        }))
    };
    let mut body = run_body("r2");
    body["resume"] = json!([{ "interruptId": "recover", "status": "resolved" }]);
    let recovered = client_run(&tasks, &agui_handler(recovering), &body);
    assert_eq!(seen(&starts), [false, true]);
    assert_eq!(first.points().len(), first_saves);
    assert!(second.points().contains(&"interrupt"));
    assert_eq!(seen(&executed).len(), 1);
    let [(unknown, _)] = &seen(&heard)[..] else { panic!("the hook was not called once") };
    let [AgentEvent::Interrupt { request, state }] = &unknown[..] else {
        panic!("not one interrupt: {unknown:?}");
    };
    assert_eq!(request.outcome_unknown, Some(OutcomeUnknown { key: key.clone() }));
    let interrupt = json!({
        "id": request.request_id,
        "reason": "outcome_unknown",
        "message": "publish may have run: its outcome is unknown",
        "toolCallId": "call-publish",
        "expiresAt": EXPIRES_AT,
        "metadata": { "lugos": { "effect": "write", "idempotencyKey": key } },
    });
    let outcome = json!({ "type": "interrupt", "interrupts": [interrupt] });
    assert_eq!(recovered.last()["outcome"], outcome);

    // A resume whose requests were never recorded: recorded again, and nothing runs.
    let saves = (first.points().len(), second.points().len());
    let mut unrecorded = options();
    let given = AguiUnrecorded { unrecorded: unknown.clone(), run_id: state.run_id.clone() };
    unrecorded.resume = Some(Arc::new(move |_| future::ready(Ok(given.clone().into())).boxed()));
    let mut body = run_body("r3");
    body["resume"] =
        json!([{ "interruptId": request.request_id, "status": "resolved", "payload": {} }]);
    let again = client_run(&tasks, &agui_handler(unrecorded), &body);
    let [_, (events, ctx)] = &seen(&heard)[..] else { panic!("the hook was not called twice") };
    assert_eq!(events, unknown);
    assert_eq!(*ctx.request, support::posted(&body));
    assert_eq!((&*ctx.body.thread_id, &*ctx.body.run_id), ("t1", "r3"));
    assert_eq!(again.events[0]["runId"], "r3");
    assert_eq!(again.events[0]["metadata"], json!({ "lugos": { "runId": state.run_id } }));
    assert_eq!(again.last()["metadata"], json!({ "lugos": { "stopReason": "interrupted" } }));
    assert_eq!(again.last()["outcome"], outcome);
    assert_eq!((model.requests().len(), seen(&executed).len()), (2, 1));
    assert_eq!((first.points().len(), second.points().len()), saves);
}
