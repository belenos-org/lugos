// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/ask.test.ts
//!
//! Elicitation through the router (ADR 0007, section 4): an `ask` call interrupts; its asker
//! answers with MCP's `ElicitResult` through a resume, and every invalid or foreign answer is
//! refused before anything is written or claimed.

mod support;

use lugos_ag_ui::AguiAssignContext;
use lugos_core::HttpRequest;
use lugos_hitl::RecordOptions;
use serde_json::{Value, json};
use std::sync::Arc;
use support::router::{
    DAY, Harness, Setup, approve, ask_input, call_turn, content, resolved, response_schema,
    resume_request, rule, run_request, tool_result_seen,
};
use support::{Seen, done, push, requests_of, respond, seen};

fn answer() -> Value {
    json!({ "text": "Two paper copies of Dune." })
}

fn accept(content: Value) -> Value {
    json!({ "action": "accept", "content": content })
}

/// [`content`] with `key` set to `value`.
fn with(key: &str, value: Value) -> Value {
    let mut changed = content();
    changed[key] = value;
    changed
}

fn asking() -> Harness {
    let h = Harness::new(Setup { tools: &["publish"], ask: true, ..Setup::default() });
    h.set_can_answer(rule(|_, _, _| true));
    h
}

fn draft() -> Value {
    json!({ "text": "draft" })
}

/// FR-ASK6: given the plugin with approvals (memory store, fixed clock at 2200-01-01, canAnswer
/// true) and an agent with askTool() and endOn: 'answer'; a run interrupted by ask; a run
/// interrupted by a tool approval; a run whose reply calls ask and a tool that needs approval, when
/// the client resumes the first, as its asker, with { action: 'accept', content } valid against the
/// schema; raw resumes send a bare content object, content with a wrong type, a missing required
/// property, an extra property, a value outside an enum, and an { answer: 'approved' } payload;
/// and, for the approval request, { action: 'accept', content }; the third run is resumed with an
/// answer to its approval request only, then the valid resume runs ask once, the model receives {
/// action: 'accept', content }, and the run ends with success and the answer value as result; each
/// invalid resume gets 400; the records stay pending, the runs are not claimed and no tool runs;
/// the partial resume streams an interrupt outcome listing the pending elicitation with reason:
/// 'elicitation' and its responseSchema
#[test]
fn only_a_valid_answer_resumes_the_run() {
    let h = asking();
    h.next(call_turn(&[("ask", ask_input())]));
    let first = h.new_run("r1");
    assert_eq!(first.last()["outcome"]["interrupts"][0]["reason"], "elicitation");
    h.next(call_turn(&[("publish", draft())]));
    h.new_run("r2");
    let (ask, publish) = (h.request_for("ask"), h.request_for("publish"));

    let invalid = [
        (&ask, content()),
        (&ask, accept(with("copies", json!("2")))),
        (&ask, accept(json!({ "copies": 2 }))),
        (&ask, accept(with("note", json!("extra")))),
        (&ask, accept(with("format", json!("scroll")))),
        (&ask, json!({ "answer": "approved" })),
        (&publish, accept(content())),
    ];
    for (id, payload) in invalid {
        let actor = if *id == ask { "author" } else { "editor" };
        let refused = h.resume_as(Some(actor), &[resolved(id, payload.clone())]);
        assert_eq!(refused.status, 400, "{payload}");
    }
    assert_eq!(h.each("status"), ["pending", "pending"]);
    assert_eq!(h.claimed(), [false, false]);
    assert!(h.log.started().is_empty());

    let resumed = h.next(call_turn(&[("answer", answer())]));
    let second = h.resume_as(Some("author"), &[resolved(&ask, accept(content()))]);
    assert_eq!(h.log.started(), ["ask"]);
    let received = json!({ "kind": "value", "output": accept(content()) });
    assert_eq!(tool_result_seen(&resumed, "call-ask"), received);
    assert!(second.succeeded());
    assert_eq!(second.last()["result"], answer());

    h.next(call_turn(&[("ask", ask_input()), ("publish", draft())]));
    h.new_run("r3");
    let (ask, publish) = (h.request_for("ask"), h.request_for("publish"));
    let partial = h.resume(&[approve(&publish)]);
    assert_eq!(partial.interrupts(), [ask]);
    let listed = &partial.last()["outcome"]["interrupts"][0];
    assert_eq!(listed["reason"], "elicitation");
    assert_eq!(listed["responseSchema"], response_schema());
    assert_eq!(h.log.started(), ["ask"]);
}

/// FR-ASK7: given the run of FR-ASK6 interrupted by ask, when its asker resumes it with { action:
/// 'decline' }, with { action: 'cancel' } and with status cancelled, then each resume runs; the
/// model receives a denied result with message declined, cancelled and cancelled; the records are
/// denied with action decline, cancel and cancel and those reasons; ask's execute never runs
#[test]
fn a_declined_question_is_a_denied_result() {
    let h = asking();
    let entries: [fn(&str) -> Value; 3] = [
        |id| resolved(id, json!({ "action": "decline" })),
        |id| resolved(id, json!({ "action": "cancel" })),
        |id| json!({ "interruptId": id, "status": "cancelled" }),
    ];
    let mut received = Vec::new();
    for entry in entries {
        h.next(call_turn(&[("ask", ask_input())]));
        let interrupt = h.new_run("r").interrupts().remove(0);
        let model = h.next(call_turn(&[("answer", answer())]));
        assert!(h.resume_as(Some("author"), &[entry(&interrupt)]).succeeded());
        received.push(tool_result_seen(&model, "call-ask"));
    }
    let denied = ["declined", "cancelled", "cancelled"].map(
        |message| json!({ "kind": "denied", "output": { "code": "denied", "message": message } }),
    );
    assert_eq!(received, denied);
    assert_eq!(h.each("status"), ["denied", "denied", "denied"]);
    assert_eq!(h.each("action"), ["decline", "cancel", "cancel"]);
    assert_eq!(h.each("reason"), ["declined", "cancelled", "cancelled"]);
    assert!(h.log.started().is_empty());
}

/// What `assign` saw: the tools of the interrupts, the request and the actor.
type Assigned = Seen<(Vec<String>, Arc<HttpRequest>, String)>;

fn recording_assign(h: &Harness) -> Assigned {
    let assigned = Assigned::default();
    let heard = assigned.clone();
    h.set_assign(Arc::new(move |events, AguiAssignContext { request, actor }| {
        let requests = requests_of(&events);
        assert_eq!(requests.len(), events.len(), "an event that is no interrupt");
        let tools = requests.into_iter().filter_map(|request| request.call).map(|call| call.name);
        push(&heard, (tools.collect(), request, actor));
        done(RecordOptions::new(["editor"], DAY))
    }));
    assigned
}

/// FR-ASK9: given the plugin with approvals whose actor hook reads a request header, whose assign
/// records its arguments and returns ['editor'], and whose canAnswer always returns true; alice
/// runs an agent whose reply calls ask and a write tool that needs approval; a second app, the same
/// but with an actor hook that returns a 401 Response, when the run interrupts; raw resumes answer
/// the elicitation as bob, then as alice; in the second app, a run interrupts with ask, then assign
/// receives the interrupt events and { request, actor: 'alice' } of the run's request; the
/// elicitation record's assignees are ['alice'] and the approval record's ['editor']; bob's resume
/// gets 403: both records stay pending, the run is not claimed and no tool runs; alice's resume
/// runs ask; the 401 run ends with RUN_ERROR code interrupt_not_recorded, and nothing is recorded
#[test]
fn a_question_is_for_its_asker_alone() {
    let h = asking();
    let (assigned, consulted) = (recording_assign(&h), Seen::default());
    let asked = consulted.clone();
    h.set_can_answer(rule(move |actor, _, _| {
        push(&asked, actor.to_owned());
        true
    }));

    h.next(call_turn(&[("ask", ask_input()), ("publish", draft())]));
    let request = run_request("alice", "r1");
    let interrupted = h.send(request.clone());
    assert_eq!(interrupted.interrupts().len(), 2);
    let calls = seen(&assigned);
    let [(tools, seen_request, actor)] = &calls[..] else { panic!("not one call: {calls:?}") };
    assert_eq!((&tools[..], actor.as_str()), (&["ask", "publish"].map(str::to_owned)[..], "alice"));
    assert_eq!(**seen_request, request);
    assert_eq!(h.each("toolName"), ["ask", "publish"]);
    assert_eq!(h.each("assignees"), [json!(["alice"]), json!(["editor"])]);

    let (ask, publish) = (h.request_for("ask"), h.request_for("publish"));
    let answers = [resolved(&ask, accept(content())), approve(&publish)];
    assert_eq!(h.resume_as(Some("bob"), &answers).status, 403);
    assert!(seen(&consulted).is_empty());
    assert_eq!(h.each("status"), ["pending", "pending"]);
    assert_eq!(h.claimed(), [false]);
    assert!(h.log.started().is_empty());

    h.next(call_turn(&[("answer", answer())]));
    let alice = h.send(resume_request("writer", Some("alice"), "r1b", &answers));
    assert!(alice.succeeded());
    assert_eq!(seen(&consulted), ["alice", "alice"]);
    let mut started = h.log.started();
    started.sort_unstable();
    assert_eq!(started, ["ask", "publish"]);

    let second = asking();
    let assigned = recording_assign(&second);
    second.policy.lock().expect("unpoisoned").actor = Arc::new(|_| done(respond(401, "").into()));
    second.next(call_turn(&[("ask", ask_input())]));
    let refused = second.new_run("r2");
    assert_eq!(refused.last()["type"], "RUN_ERROR");
    assert_eq!(refused.last()["code"], "interrupt_not_recorded");
    assert_eq!(json!(second.store.to_json()), json!({ "records": [], "runs": [] }));
    assert!(seen(&assigned).is_empty());
}
