// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/stop-a-run-when-the-client-leaves.test.ts
//!
//! Task: stop paying for a run nobody reads. A new run stops when its client leaves; a resumed
//! one goes on, since the tool a person approved must not be left half done. An aborted model
//! call is one whose stream the run dropped (divergence D-3).

mod support;

use lugos_ag_ui::{AguiHandlerOptions, AguiResume, agui_handler};
use lugos_core::{
    AbortController, AgentEvent, Budget, Effect, StopReason, ToolContext, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use support::{
    Heard, Latch, Seen, SlowModel, Tasks, TestTool, agent_options, approved, done, is,
    parse_frames, paused, post, posted, push, read_text, read_until, recording, reply, resume_body,
    run_body, scripted, seen, start,
};

/// given a new run and a resumed run, when the client aborts the request or cancels the response
/// body, then the new run stops: its model call is aborted and the stream ends with RUN_FINISHED
/// cancelled, stopReason aborted; and the approved resume still finishes: its tool completes, its
/// next model call is not aborted, and it ends with end
#[test]
fn a_new_run_stops_and_a_resumed_one_goes_on() {
    // A new run, aborted by its request's signal, then one whose body is dropped.
    for by_signal in [true, false] {
        let (tasks, model, leaving) =
            (Tasks::default(), SlowModel::default(), AbortController::new());
        let dropped = model.dropped.clone();
        let agent = define_agent(Arc::new(model), Budget::new(2), agent_options(Vec::new()));
        let options = AguiHandlerOptions::new(agent.expect("an agent"), start, tasks.spawn());
        let handle = agui_handler(options);
        let mut body = tasks.block_on(handle(posted(&run_body("run-1")), leaving.signal())).body;
        tasks.block_on(read_until(&mut body, is("TEXT_MESSAGE_CONTENT")));
        if by_signal {
            leaving.abort();
            let events = parse_frames(&tasks.block_on(read_text(body)));
            let last = events.last().expect("a terminal event");
            assert_eq!(last["outcome"], json!({ "type": "cancelled" }));
            assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": "aborted" } }));
        } else {
            drop(body);
            tasks.settle();
        }
        assert!(dropped.load(Ordering::SeqCst), "the model call goes on");
        assert_eq!(tasks.open(), 0);
    }

    // A resumed run: once an approved write tool runs, the client cannot stop it.
    let (tasks, executed, heard) =
        (Tasks::default(), Seen::<(&str, bool)>::default(), Heard::default());
    let (started, finish) = (Latch::new(), Latch::new());
    let (log, starting, finishing) = (executed.clone(), started.clone(), finish.clone());
    let publish = TestTool::new("publish", Effect::Write, move |ctx: ToolContext| {
        let (log, finishing) = (log.clone(), finishing.clone());
        starting.abort();
        Box::pin(async move {
            finishing.signal().fired().await;
            push(&log, ("published", ctx.signal.is_aborted()));
            Ok(json!({ "published": true }).into())
        })
    });
    let script = vec![reply(&[], &[("call-1", "publish", "{}")]), reply(&["Published."], &[])];
    let (agent, model) = scripted(script, vec![Arc::new(publish)]);
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    options.interrupts = Some(recording(&heard));
    let recorded = heard.clone();
    options.resume = Some(Arc::new(move |_| {
        let (request, state) = paused(&recorded);
        done(AguiResume::new(state, approved(&request), ()).into())
    }));
    // Activities see every event, so this one tells the test how the resumed run ended.
    let ended = Seen::<StopReason>::default();
    let ending = ended.clone();
    options.activities = Some(Arc::new(move |event| {
        if let AgentEvent::RunFinished { stop_reason, .. } = event {
            push(&ending, *stop_reason);
        }
        None
    }));
    let handle = agui_handler(options);
    let first = tasks.block_on(post(&handle, &run_body("run-1")));
    tasks.block_on(read_text(first.body));

    let client = AbortController::new();
    let body = resume_body("run-2", &[&paused(&heard).0.request_id]);
    let response = tasks.block_on(handle(posted(&body), client.signal()));
    tasks.block_on(started.signal().fired());
    client.abort();
    drop(response);
    finish.abort();
    tasks.settle();

    assert_eq!(seen(&ended), [StopReason::Interrupted, StopReason::End]);
    assert_eq!(seen(&executed), [("published", false)]);
    assert_eq!((model.requests().len(), tasks.open()), (2, 0));
}
