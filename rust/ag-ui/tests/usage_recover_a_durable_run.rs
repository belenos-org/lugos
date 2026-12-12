// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/recover-a-durable-run.test.ts
//!
//! Task: serve durable runs, so that a run whose process dies while it runs an approved tool can
//! be recovered by sending the same resume again. Here a tool call that never settles stands for a
//! process that died in the middle of it: its lease is never renewed, and the clock is moved past
//! it.

mod support;

use futures::FutureExt;
use futures::future;
use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext, agui_router};
use lugos_core::{AbortSignal, Effect, ToolContext};
use lugos_hitl::{
    DeskOptions, DurableRuns, create_approvals, memory_approval_store, memory_run_store,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::Arc;
use support::router::{
    Answered, FUTURE, MovableClock, approvals, approve, resolved, resume_request, run_request, send,
};
use support::{Seen, Tasks, TestTool, done, push, reply, scripted, seen};

const LEASE_MS: u64 = 60_000;

/// given a durable desk and an approved publish whose process dies mid-call, when the editor
/// resends the resume before the lease expires, after it, again, with an edit, then approved, then
/// after the end, then 409, an outcome_unknown interrupt with its key twice, 400, a rerun under
/// that key, and 409
#[test]
fn the_same_resume_recovers_the_run() -> Result<(), Box<dyn std::error::Error>> {
    let clock = MovableClock::new(FUTURE);
    let mut options = DeskOptions::new(Arc::new(memory_approval_store()), clock.clone());
    // Your database adapters in production; lease owners must be unique across processes.
    options.runs = Some(DurableRuns {
        store: Arc::new(memory_run_store()),
        ids: Arc::new(sequential_ids("owner-")),
        lease_ms: LEASE_MS,
    });
    let desk = Arc::new(create_approvals(options)?);

    // The first execution of `publish` never settles: the process "dies" inside it.
    let keys = Seen::<String>::default();
    let used = keys.clone();
    let publish = TestTool::new("publish", Effect::Write, move |ctx: ToolContext| {
        push(&used, ctx.idempotency_key); // the key a real tool passes to the service it calls
        if seen(&used).len() == 1 {
            return future::pending().boxed();
        }
        done(json!("published").into())
    });
    // One scripted model for the whole run, across its executions: it asks to publish, then, once
    // publish has run, answers.
    let script = vec![
        reply(&[], &[("call-1", "publish", "{\"slug\":\"harbour\"}")]),
        reply(&["Published."], &[]),
    ];
    let writer = scripted(script, vec![Arc::new(publish)]).0;
    // A new run is made durable here; a resumed run gets its save port from the desk.
    let saving = desk.clone();
    let start = move |ctx: AguiStartContext| {
        let mut start = AguiStart::new("Publish the harbour article.", ());
        if !ctx.resuming {
            start.durable = match saving.durable_run() {
                Ok(durable) => Some(durable),
                Err(error) => return future::ready(Err(error.into())).boxed(),
            };
        }
        done(start.into())
    };
    let tasks = Tasks::default();
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    let consulted = Seen::default();
    let asked = consulted.clone();
    let mut hooks = approvals(desk);
    hooks.can_answer = Some(Arc::new(move |actor, record, _| {
        push(&asked, record.request_id);
        done(actor == "editor")
    }));
    options.approvals = Some(hooks);
    let serve = agui_router(options)?;
    let resume = |entry: &Value| -> Answered {
        let entries = std::slice::from_ref(entry);
        send(&tasks, &serve, resume_request("writer", Some("editor"), "r2", entries))
    };

    let interrupted = send(&tasks, &serve, run_request("editor", "r1"));
    let approved = approve(&interrupted.interrupts()[0]);

    // The editor approves; publish starts and its process dies: the stream never ends.
    let request = resume_request("writer", Some("editor"), "r2", std::slice::from_ref(&approved));
    let dying = tasks.block_on(serve(request, AbortSignal::default()));
    assert_eq!(dying.status, 200);
    tasks.settle();
    assert_eq!(seen(&keys).len(), 1);

    // While the lease is live, another execution may still be running it.
    clock.set(FUTURE + LEASE_MS - 1);
    assert_eq!(resume(&approved).status, 409);

    // Once it has expired, the same resume recovers the run from its latest save. publish may have
    // run, so a person decides whether to run it again.
    clock.set(FUTURE + LEASE_MS);
    let recovered = resume(&approved);
    let listed = &recovered.last()["outcome"]["interrupts"][0];
    assert_eq!(
        (&listed["reason"], &listed["toolCallId"]),
        (&json!("outcome_unknown"), &json!("call-1"))
    );
    let metadata = json!({ "lugos": { "effect": "write", "idempotencyKey": seen(&keys)[0] } });
    assert_eq!(listed["metadata"], metadata);
    // Until it is answered, a resend lists it again, with its kind and key.
    assert_eq!(resume(&approved).last()["outcome"], recovered.last()["outcome"]);

    // A retry runs with the original input under the same key: an edited input gets 400, before
    // the policy is even asked.
    let unknown = &recovered.interrupts()[0];
    let asked = seen(&consulted).len();
    let edited = resolved(unknown, json!({ "answer": "approved", "input": {} }));
    assert_eq!(resume(&edited).status, 400);
    assert_eq!(seen(&consulted).len(), asked);

    assert!(resume(&approve(unknown)).succeeded());
    let keys_used = seen(&keys);
    assert_eq!(keys_used.len(), 2);
    assert_eq!(keys_used[0], keys_used[1]);

    // The run has ended: a resend gets 409 and runs nothing.
    assert_eq!(resume(&approve(unknown)).status, 409);
    assert_eq!(seen(&keys).len(), 2);
    Ok(())
}
