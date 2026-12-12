// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/serve-a-durable-run.test.ts
//!
//! Task: serve a run that survives a crash. `start` gives the save port of a new record, and the
//! `resume` hook the one of the claimed record.

mod support;

use futures::FutureExt;
use lugos_ag_ui::{
    AguiHandlerOptions, AguiRequestContext, AguiResume, AguiStart, AguiStartContext,
    AguiUnrecorded, agui_handler,
};
use lugos_core::{
    AgentEvent, Approvals, Effect, JournalEntry, RunEnd, Save, SavePort, StopReason, ToolContext,
};
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use support::{
    Heard, SavePortDouble, Seen, Tasks, TestTool, client_run, done, is, post, publish, push,
    read_text, read_until, recording, reply, run_body, scripted, seen, types_of,
};

/// A `start` hook whose runs save through `durable`.
fn starting(
    durable: &Arc<SavePortDouble>,
) -> impl Fn(
    AguiStartContext,
) -> futures::future::BoxFuture<
    'static,
    Result<lugos_ag_ui::AguiStarted, lugos_core::BoxError>,
> + Send
+ Sync
+ 'static {
    let durable = durable.clone();
    move |_| {
        let mut start = AguiStart::new("Publish my draft.", ());
        start.durable = Some(durable.clone());
        done(start.into())
    }
}

/// given a start hook that returns a save port as durable, when a client starts a run, then the run
/// is saved as created before the client reads RUN_STARTED
#[test]
fn the_record_exists_before_the_client_learns_of_the_run() {
    let (tasks, log) = (Tasks::default(), Seen::<String>::default());
    let durable = SavePortDouble::new("save", &log);
    let (agent, _) = scripted(vec![reply(&["Done."], &[])], Vec::new());
    let handle = agui_handler(AguiHandlerOptions::new(agent, starting(&durable), tasks.spawn()));

    let mut body = tasks.block_on(post(&handle, &run_body("run-1"))).body;
    let first = tasks.block_on(read_until(&mut body, is("RUN_STARTED")));
    push(&log, types_of(&first)[0].to_owned());
    tasks.block_on(read_text(body));

    // The record exists before the client learns of the run.
    assert_eq!(seen(&log)[..2], ["save:created", "save:created:done"]);
    assert!(seen(&log).contains(&"RUN_STARTED".to_owned()));
    let saves = durable.saves.lock().expect("unpoisoned");
    let Some(Save::End { end: RunEnd::Stopped { stop_reason, .. }, .. }) = saves.last() else {
        panic!("{:?}", saves.last());
    };
    assert_eq!(*stop_reason, StopReason::End);
}

/// given a durable run that paused but whose requests were never recorded, when the client sends a
/// resume and the hook answers unrecorded, then the interrupts hook records them with this request,
/// the client reads the interrupt outcome, and no model call is made
#[test]
fn unrecorded_requests_are_recorded_later() {
    let (tasks, heard, store_up) = (Tasks::default(), Heard::default(), AtomicBool::new(false));
    let (durable, store_up) = (SavePortDouble::new("save", &Seen::default()), Arc::new(store_up));
    let script = vec![reply(&[], &[("call-1", "publish", "{}")])];
    let (agent, model) = scripted(script, vec![publish()]);
    let options = || {
        let mut options = AguiHandlerOptions::new(agent.clone(), starting(&durable), tasks.spawn());
        let (record, up) = (recording(&heard), store_up.clone());
        options.interrupts = Some(Arc::new(move |events, ctx| {
            // The approval store is down the first time: the requests stay unrecorded.
            if !up.load(Ordering::SeqCst) {
                return async { Err("the approval store is down".into()) }.boxed();
            }
            record(events, ctx)
        }));
        options
    };
    let failed = client_run(&tasks, &agui_handler(options()), &run_body("run-1"));
    assert_eq!(failed.last()["code"], "interrupt_not_recorded");

    // Later, the durable record still holds the paused state and its requests.
    let state = durable.state("interrupt");
    store_up.store(true, Ordering::SeqCst);
    let events = state.approvals.iter().map(|request| AgentEvent::Interrupt {
        request: request.clone(),
        state: Box::new(state.clone()),
    });
    let events: Vec<AgentEvent> = events.collect();
    let unrecorded = AguiUnrecorded { unrecorded: events.clone(), run_id: state.run_id.clone() };
    let mut resuming = options();
    resuming.resume = Some(Arc::new(move |_| done(unrecorded.clone().into())));
    let mut body = run_body("run-2");
    body["resume"] = json!([{ "interruptId": "any", "status": "resolved" }]);

    let client = client_run(&tasks, &agui_handler(resuming), &body);

    let [(recorded, ctx)] = &seen(&heard)[..] else { panic!("the hook did not record once") };
    assert_eq!((recorded, &*ctx.body.run_id), (&events, "run-2"));
    assert_eq!(types_of(&client.events), ["RUN_STARTED", "RUN_FINISHED"]);
    assert_eq!(client.events[0]["metadata"], json!({ "lugos": { "runId": state.run_id } }));
    let interrupt = &client.last()["outcome"]["interrupts"][0];
    assert_eq!(interrupt["id"], json!(state.approvals[0].request_id));
    assert_eq!(interrupt["reason"], "tool_approval");
    assert_eq!(interrupt["toolCallId"], "call-1");
    assert_eq!(model.requests().len(), 1);
}

/// given a durable run whose process died while a write tool ran, when the client resumes it from
/// its last checkpoint, then the client reads an outcome_unknown interrupt with the idempotency key
/// the tool received, and the tool does not run again
#[test]
fn a_write_of_unknown_outcome_is_asked_about() {
    let (tasks, keys) = (Tasks::default(), Seen::<String>::default());
    let sent = keys.clone();
    let send = TestTool::new("send_invoice", Effect::Write, move |ctx: ToolContext| {
        push(&sent, ctx.idempotency_key);
        done(json!({ "sent": true }).into())
    });
    let script = vec![reply(&[], &[("call-1", "send_invoice", "{}")]), reply(&["Sent."], &[])];
    let (agent, _) = scripted(script, vec![Arc::new(send.unapproved())]);
    let first = SavePortDouble::new("first", &Seen::default());
    let handle =
        agui_handler(AguiHandlerOptions::new(agent.clone(), starting(&first), tasks.spawn()));
    client_run(&tasks, &handle, &run_body("run-1"));
    // The record as a crash right after the tool call began would have left it: the checkpoint of
    // the reply, and a journal entry with no outcome.
    let (checkpoint, key) = (first.state("reply"), first.begun());
    let mut options = AguiHandlerOptions::new(agent, support::start, tasks.spawn());
    options.interrupts = Some(recording(&Heard::default()));
    // The resume runs over the claimed record: its own save port, with the stored journal.
    let journal = vec![JournalEntry { key: key.clone(), attempt: None, outcome: None }];
    let claimed = SavePortDouble::with_journal("claimed", &Seen::default(), journal);
    options.resume = Some(Arc::new(move |_: AguiRequestContext| {
        let mut resumed = AguiResume::new(checkpoint.clone(), Approvals::new(), ());
        resumed.durable = Some(claimed.clone() as Arc<dyn SavePort>);
        done(resumed.into())
    }));
    let mut body = run_body("run-2");
    body["resume"] = json!([{ "interruptId": "recover", "status": "resolved" }]);

    let client = client_run(&tasks, &agui_handler(options), &body);

    let interrupt = &client.last()["outcome"]["interrupts"][0];
    assert_eq!(interrupt["reason"], "outcome_unknown");
    assert_eq!(interrupt["message"], "send_invoice may have run: its outcome is unknown");
    assert_eq!(interrupt["toolCallId"], "call-1");
    // Approved, the tool runs again with this key, so it can tell a repeat.
    let metadata = json!({ "lugos": { "effect": "write", "idempotencyKey": key } });
    assert_eq!(interrupt["metadata"], metadata);
    assert_eq!(seen(&keys), [key]);
}
