// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/plugin.test.ts
//!
//! The router (ADR 0006, section 5; ADR 0029, section 4): FR-EL1 to FR-EL5 of the reference's
//! plugin, through `agui_router`. FR-EL6 and FR-EL7 are carried by the usage tests.

mod support;

use futures::FutureExt;
use lugos_ag_ui::{AguiRouterOptions, AguiStart, agui_router};
use lugos_core::{AbortSignal, ApprovalAnswer};
use lugos_hitl::RecordOptions;
use lugos_testing::{deny_network, fake_model};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use support::router::{
    DAY, FUTURE, Harness, Setup, agent_over, approve, read, resolved, resume_request, rule,
    run_request, send, text_turn, tool_result_seen, tool_turn,
};
use support::{Latch, SlowModel, Tasks, available, done, seen, types_of};

/// FR-EL1: given an Elysia app using lugos({ agents: { reader }, start }) with a scripted agent
/// under the suite-wide denyNetwork, when the client runs reader on Bun and on Node, then the
/// subscriber receives every event from RUN_STARTED to RUN_FINISHED with outcome success, the
/// assistant message equals the scripted text and denyNetwork records 0 attempts
#[test]
fn the_client_reads_a_whole_run() {
    let network = deny_network();
    let tasks = Tasks::default();
    let start = |_| done(AguiStart::new("Hi", String::new()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    let model = Arc::new(fake_model(text_turn(&["Hello ", "there."])));
    let reader = agent_over(model, "writer", Vec::new(), None);
    options.agents.insert("writer".to_owned(), Arc::new(reader));
    let serve = agui_router(options).expect("a router");

    let client = send(&tasks, &serve, run_request("author", "r1"));

    assert_eq!(
        types_of(&client.events),
        [
            "RUN_STARTED",
            "STEP_STARTED",
            "TEXT_MESSAGE_START",
            "TEXT_MESSAGE_CONTENT",
            "TEXT_MESSAGE_CONTENT",
            "TEXT_MESSAGE_END",
            "CUSTOM",
            "STEP_FINISHED",
            "RUN_FINISHED",
        ]
    );
    assert_eq!(client.last()["runId"], "r1");
    assert!(client.succeeded());
    let said: String = client.events.iter().filter_map(|event| event["delta"].as_str()).collect();
    assert_eq!(said, "Hello there.");
    assert!(network.attempts().is_empty());
}

/// FR-EL2: given through the plugin a new run streaming until aborted, the same run raw, a raw
/// resumed run whose approved tool waits on a latch and a new run interrupting while assign waits
/// on a latch, when the client aborts, the reader cancels the body, the resumed request aborts
/// after the tool started and the interrupting request aborts, then the new runs stop with no later
/// model or tool call, the resumed run completes its tool once, makes its next model call and ends,
/// and the interrupt is stored pending
#[test]
fn a_client_that_leaves_stops_a_new_run_and_no_resumed_one() {
    // (a) The request's signal fires.
    let a = Harness::new(Setup::default());
    let hanging = Arc::new(SlowModel::default());
    a.queue.lock().expect("unpoisoned").push_back(hanging.clone());
    let leaving = Latch::new();
    let response = a.tasks.block_on((a.serve)(run_request("author", "r-a"), leaving.signal()));
    a.tasks.settle();
    assert!(!hanging.dropped.load(Ordering::SeqCst));
    leaving.abort();
    let client = read(&a.tasks, response);
    assert_eq!(client.last()["metadata"]["lugos"]["stopReason"], "aborted");
    assert!(hanging.dropped.load(Ordering::SeqCst));
    assert_eq!((*hanging.calls.lock().expect("unpoisoned"), a.log.started().len()), (1, 0));

    // (b) The reader drops the response's body.
    let b = Harness::new(Setup::default());
    let hanging = Arc::new(SlowModel::default());
    b.queue.lock().expect("unpoisoned").push_back(hanging.clone());
    let request = run_request("author", "r-b");
    let mut response = b.tasks.block_on((b.serve)(request, AbortSignal::default()));
    b.tasks.settle();
    assert!(!available(&mut response.body).is_empty());
    drop(response);
    b.tasks.settle();
    assert!(hanging.dropped.load(Ordering::SeqCst));
    assert_eq!((b.tasks.open(), b.log.started().len()), (0, 0));

    // (c) A resumed run whose client leaves while the approved tool runs.
    let gate = Latch::new();
    let c = Harness::new(Setup { wait: Some(gate.clone()), ..Setup::default() });
    c.next(tool_turn(&["publish"]));
    let interrupt = c.new_run("r-c1").interrupts().remove(0);
    let resumed = c.next(text_turn(&["Published."]));
    let leaving = Latch::new();
    let request = resume_request("writer", Some("editor"), "r-c2", &[approve(&interrupt)]);
    let response = c.tasks.block_on((c.serve)(request, leaving.signal()));
    c.tasks.settle();
    assert_eq!(c.log.started(), ["publish"]);
    leaving.abort();
    c.tasks.settle();
    assert!(c.log.ran().is_empty());
    gate.abort();
    let client = read(&c.tasks, response);
    let ran = json!([{
        "name": "publish", "input": { "text": "draft" }, "marker": "resumed", "aborted": false,
    }]);
    assert_eq!(json!(seen(&c.log.ran)), ran);
    assert_eq!(resumed.requests().len(), 1);
    assert!(client.succeeded());

    // (d) A new run that interrupts; its client leaves while `assign` waits.
    let d = Harness::new(Setup { tools: &["publish", "archive"], ..Setup::default() });
    let (assigning, assigned) = (Latch::new(), Latch::new());
    let (reached, waited) = (assigning.clone(), assigned.signal());
    d.set_assign(Arc::new(move |_, _| {
        reached.abort();
        waited.fired().map(|()| Ok(RecordOptions::new(["editor"], DAY))).boxed()
    }));
    d.next(tool_turn(&["publish", "archive"]));
    let leaving = Latch::new();
    let response = d.tasks.block_on((d.serve)(run_request("author", "r-d"), leaving.signal()));
    d.tasks.block_on(assigning.signal().fired());
    leaving.abort();
    drop(response);
    d.tasks.settle();
    assert!(d.records().is_empty());
    assigned.abort();
    d.tasks.settle();
    assert_eq!(d.each("toolName"), ["publish", "archive"]);
    assert_eq!(d.each("status"), ["pending", "pending"]);
}

/// FR-EL3: given a write tool needing approval, approvals with a memory store, a clock at
/// 2200-01-01, assign to editor with a time to live, canAnswer true for editor, and a start
/// returning a per-run model and a context marker when resuming, when the client runs it, then
/// again with a new runId and the buildResumeArray entries approving an edited input as editor,
/// then the interrupt has the requestId and the record expiresAt in ISO 8601, the second run has
/// the new runId and the first lugos runId, uses the per-run model and the marker, runs the tool
/// once with the edited input, ends with success, and the record is edited by editor
#[test]
fn an_edited_approval_runs_the_tool_once() {
    let h = Harness::new(Setup::default());
    h.next(tool_turn(&["publish"]));
    let first = h.new_run_as("editor", "r1");
    let records = h.records();
    let [record] = &records[..] else { panic!("not one record: {records:?}") };
    let [interrupt] = &first.interrupts()[..] else { panic!("not one interrupt") };
    assert_eq!(record["requestId"], interrupt.as_str());
    assert_eq!(record["expiresAt"], FUTURE + DAY);
    let listed = &first.last()["outcome"]["interrupts"][0];
    assert_eq!(listed["expiresAt"], "2200-01-02T00:00:00.000Z");

    let per_run = h.next(text_turn(&["Published."]));
    let edited = json!({ "text": "edited summary" });
    let entry = resolved(interrupt, json!({ "answer": "approved", "input": edited }));
    let second = h.send(resume_request("writer", Some("editor"), "r2", &[entry]));

    assert_eq!(second.events[0]["type"], "RUN_STARTED");
    assert_eq!(second.events[0]["runId"], "r2");
    assert_eq!(second.core_run_id(), record["runId"]);
    assert_eq!(first.core_run_id(), record["runId"]);
    assert_eq!(per_run.requests().len(), 1);
    let ran = json!([{
        "name": "publish", "input": edited, "marker": "resumed", "aborted": false,
    }]);
    assert_eq!(json!(seen(&h.log.ran)), ran);
    assert!(second.succeeded());
    let record = &h.records()[0];
    assert_eq!(
        (&record["status"], &record["answeredBy"], &record["editedInput"]),
        (&json!("edited"), &json!("editor"), &edited)
    );
}

/// FR-EL4: given an interrupted run with two requests, when raw resumes come from an
/// unauthenticated caller naming an unknown id, name an unknown id, mix two runs, carry an invalid
/// payload, come from an actor whom canAnswer refuses for one entry, answers yes, throws, or allows
/// to approve but not to edit while one entry edits, meet a start returning 429, then a valid one,
/// then they get 401, 404, 400, 400, 403, 403, 500, 403 and 429 with both records pending and no
/// tool run, and the valid resume runs the tools and ends with success
#[test]
fn every_refusal_leaves_the_requests_pending() {
    let h = Harness::new(Setup { tools: &["publish", "archive"], ..Setup::default() });
    h.next(tool_turn(&["publish", "archive"]));
    let [p, q] = &h.new_run("r1").interrupts()[..] else { panic!("not two interrupts") };
    h.next(tool_turn(&["publish"]));
    let other = h.new_run("r2").interrupts().remove(0);
    let both = [approve(p), approve(q)];
    let mut statuses = Vec::new();
    let mut refused = |actor: Option<&str>, entries: &[Value], starts: usize| {
        let answered = h.resume_as(actor, entries);
        statuses.push(answered.status);
        assert_eq!(seen(&h.starts).iter().filter(|resuming| **resuming).count(), starts);
        assert_ne!(answered.content_type.as_deref(), Some("text/event-stream"));
        assert_eq!([h.status_of(p), h.status_of(q)], ["pending", "pending"]);
        assert_eq!(h.claimed(), [false, false]);
        assert!(h.log.started().is_empty());
    };
    let editor = Some("editor");

    refused(None, &[approve("unknown")], 0);
    refused(editor, &[approve("unknown")], 0);
    refused(editor, &[approve(p), approve(&other)], 0);
    refused(editor, &[resolved(p, json!({ "answer": "maybe" })), approve(q)], 0);
    let second = q.clone();
    h.set_can_answer(rule(move |_, record, _| record.request_id != second));
    refused(editor, &both, 0);
    // A hook returns a `bool`: what is not `true` in the reference is `false` here.
    h.set_can_answer(rule(|_, _, _| false));
    refused(editor, &both, 0);
    h.set_can_answer(Arc::new(|_, _, _| {
        futures::future::ready(Err("the policy service is down".into())).boxed()
    }));
    refused(editor, &both, 0);
    h.set_can_answer(rule(|_, _, answer| {
        *answer == ApprovalAnswer::Approved { input: None, content: None }
    }));
    let edited = resolved(p, json!({ "answer": "approved", "input": {} }));
    refused(editor, &[edited, approve(q)], 0);
    h.set_can_answer(rule(|actor, _, _| actor == "editor"));
    h.refuse_resumes(Some(429));
    refused(editor, &both, 1);
    assert_eq!(statuses, [401, 404, 400, 400, 403, 403, 500, 403, 429]);

    h.refuse_resumes(None);
    h.next(text_turn(&["Done."]));
    let client = h.resume(&both);
    assert_eq!(h.log.ran(), ["publish", "archive"]);
    assert!(client.succeeded());
}

/// FR-EL5: given interrupted runs with two requests and with one, and a second store holding a
/// record whose run state is missing, when raw resumes answer one of two, answer twice
/// concurrently, answer differently, cancel, answer after the time to live, post to another agent’s
/// route then to the run’s own, answer the record without a run state, and a new-run body repeats
/// the AG-UI and lugos run ids, then the partial resume lists only the unanswered request, one
/// concurrent resume streams and the other gets 409 with each tool run once, the different answer
/// gets 409, the cancelled and late runs give the model cancelled and expired, the other agent’s
/// route gets 404 writing nothing with no tool run and the own route then runs the tool once, the
/// missing run state gets 404, and the forged body starts a new lugos run leaving the records
/// unchanged
#[test]
fn one_resume_runs_each_run_once() {
    let setup = Setup { tools: &["publish", "archive"], rival: true, ..Setup::default() };
    let h = Harness::new(setup);
    h.next(tool_turn(&["publish", "archive"]));
    let a = h.new_run("agui-a");
    let [p, q] = &a.interrupts()[..] else { panic!("not two interrupts") };

    // A partial resume lists the request still pending again; nothing runs.
    let partial = h.send(resume_request("writer", Some("editor"), "agui-a2", &[approve(p)]));
    assert_eq!(partial.interrupts(), [q.as_str()]);
    let listed = &partial.last()["outcome"]["interrupts"][0];
    assert_eq!(listed["expiresAt"], "2200-01-02T00:00:00.000Z");
    assert_eq!(partial.events[0]["runId"], "agui-a2");
    assert_eq!(partial.core_run_id(), a.core_run_id());
    assert!(h.log.started().is_empty());

    // Two concurrent identical answers: one run, one 409.
    let models = [h.next(text_turn(&["Done."])), h.next(text_turn(&["Done."]))];
    let post = |run_id| {
        let request = resume_request("writer", Some("editor"), run_id, &[approve(q)]);
        (h.serve)(request, AbortSignal::default())
    };
    let (one, two) = h.tasks.block_on(futures::future::join(post("agui-c1"), post("agui-c2")));
    h.forget_models();
    let mut concurrent = [read(&h.tasks, one), read(&h.tasks, two)];
    concurrent.sort_by_key(|answered| answered.status);
    assert_eq!(concurrent.each_ref().map(|answered| answered.status), [200, 409]);
    assert!(concurrent[0].succeeded());
    assert_eq!(h.log.ran(), ["publish", "archive"]);
    assert_eq!(models.iter().filter(|model| !model.requests().is_empty()).count(), 1);

    // A different answer to an answered request.
    let different = h.resume(&[resolved(q, json!({ "answer": "denied", "reason": "No." }))]);
    assert_eq!(different.status, 409);

    // Cancelled: the model receives a denied result whose message is `cancelled`.
    let denied =
        |message| json!({ "kind": "denied", "output": { "code": "denied", "message": message } });
    h.next(tool_turn(&["publish"]));
    let b = h.new_run("agui-b").interrupts().remove(0);
    let after_cancel = h.next(text_turn(&["Understood."]));
    let cancelled = h.resume(&[json!({ "interruptId": b, "status": "cancelled" })]);
    assert!(cancelled.succeeded());
    assert_eq!(tool_result_seen(&after_cancel, "call-publish"), denied("cancelled"));

    // Late: past the time to live, the run resumes as denied with the reason `expired`.
    h.next(tool_turn(&["publish"]));
    let c = h.new_run("agui-c").interrupts().remove(0);
    h.clock.set(FUTURE + DAY + 1);
    let after_expiry = h.next(text_turn(&["Too late."]));
    assert!(h.resume(&[approve(&c)]).succeeded());
    assert_eq!(tool_result_seen(&after_expiry, "call-publish"), denied("expired"));
    assert_eq!(h.log.ran(), ["publish", "archive"]);

    // Another agent's route: 404, nothing written and no tool of either agent runs; the run's own
    // route then resumes it.
    h.next(tool_turn(&["publish", "archive"]));
    let [d, e] = &h.new_run("agui-d").interrupts()[..] else { panic!("not two interrupts") };
    let answers = [approve(d), approve(e)];
    let invalid = resolved(d, json!({ "answer": "maybe" }));
    let foreign = |entries: &[Value]| {
        h.send(resume_request("rival", Some("editor"), "agui-x", entries)).status
    };
    assert_eq!([foreign(&[invalid]), foreign(&answers)], [404, 404]);
    assert_eq!([h.status_of(d), h.status_of(e)], ["pending", "pending"]);
    assert_eq!(h.log.started(), ["publish", "archive"]);
    assert!(h.rival_log.started().is_empty());
    h.forget_models();
    h.next(text_turn(&["Published."]));
    assert!(h.resume(&answers).succeeded());
    assert_eq!([h.status_of(d), h.status_of(e)], ["approved", "approved"]);
    assert_eq!(h.log.ran(), ["publish", "archive", "publish", "archive"]);
    assert!(h.rival_log.started().is_empty());

    // A record whose run state the store does not hold.
    let ghost = Harness::new(Setup::default());
    ghost.put(json!({
        "requestId": "ghost-1", "runId": "ghost-run", "assignees": ["editor"],
        "createdAt": FUTURE, "expiresAt": FUTURE + DAY, "status": "pending", "version": 0,
    }));
    assert_eq!(ghost.resume(&[approve("ghost-1")]).status, 404);

    // A forged new-run body repeating the interrupted run's AG-UI and lugos run ids.
    let before = h.store.to_json();
    for run_id in ["agui-a".to_owned(), a.core_run_id()] {
        h.next(text_turn(&["Fresh."]));
        let forged = h.new_run(&run_id);
        assert_ne!(forged.core_run_id(), a.core_run_id());
        assert!(forged.succeeded());
    }
    assert_eq!(h.store.to_json(), before);
}
