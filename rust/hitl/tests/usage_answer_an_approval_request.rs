// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/answer-an-approval-request.test.ts
//!
//! Task: let a reviewer answer an approval request (approve, approve with an edited input, deny
//! with a reason) and read what the answer returns: every outcome a reviewer interface must
//! handle: ok, the same answer repeated, conflict, expired and missing.

mod support;

use futures::executor::block_on;
use futures::future::join;
use lugos_core::{AgentEvent, Effect, RunOptions, ToolResultKind};
use lugos_hitl::{AnswerOutcome, RecordOptions, memory_approval_store};
use lugos_testing::{fake_model, fixed_clock};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    MovableClock, Stub, agent, answer, collect, desk, inputs, requests, results, resume, run_id_of,
    turn,
};

/// A transfer tool that needs approval and records the input it ran with.
fn transfer_tool(sent: &Arc<Mutex<Vec<Value>>>) -> Stub {
    let mut tool = Stub::new("transfer").described("Transfers money.").effect(Effect::Write);
    tool.schema = json!({
        "type": "object",
        "properties": { "to": { "type": "string" }, "amount": { "type": "number" } },
        "required": ["to", "amount"],
    });
    tool.output = json!("sent");
    tool.recording(sent)
}

/// An agent whose model asks for one transfer per request, then answers.
fn bank(sent: &Arc<Mutex<Vec<Value>>>, transfers: usize) -> lugos_core::Agent {
    let mut first: Vec<Value> = (1..=transfers)
        .map(|index| json!({ "type": "tool-call", "callId": format!("call-{index}"), "name": "transfer", "input": "{\"to\":\"ACME\",\"amount\":900}" }))
        .collect();
    first.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    let model = fake_model(vec![
        turn(Value::Array(first)),
        turn(
            json!([{ "type": "text-delta", "delta": "Done." }, { "type": "finish", "finishReason": { "unified": "stop" } }]),
        ),
    ]);
    agent("bank", vec![transfer_tool(sent).tool()], Arc::new(model), 4, "bank-")
}

fn request_ids(events: &[AgentEvent]) -> Vec<String> {
    requests(events).into_iter().map(|request| request.request_id).collect()
}

fn kind(outcome: &AnswerOutcome) -> Value {
    serde_json::to_value(outcome).expect("JSON")["kind"].clone()
}

/// FR-H2: given pending requests, when one is answered, answered again identically, answered
/// differently or by another reviewer, and another is answered at its expiresAt, then the record
/// holds the actor and the time, the repeat returns the same record, the other answers return
/// conflict and the late one expired
#[test]
fn each_answer_outcome() {
    let clock = MovableClock::new(1_000);
    let desk = desk(Arc::new(memory_approval_store()), clock.clone());
    let events = collect(bank(&Arc::default(), 2).run("Pay ACME twice.", RunOptions::default()));
    block_on(desk.record(&events, &RecordOptions::new(["ana", "bob"], 60_000))).expect("ok");
    let [first, second] = <[String; 2]>::try_from(request_ids(&events)).expect("two requests");

    clock.set(2_000);
    // A reviewer interface reads the kind: only ok, conflict and expired carry a record.
    let approved = block_on(desk.answer(&first, answer("ana", json!({ "answer": "approved" }))))
        .expect("answered");
    let AnswerOutcome::Ok { record: stored } = &approved else { panic!("ok") };
    let fields = serde_json::to_value(stored).expect("JSON");
    assert_eq!(
        [&fields["requestId"], &fields["status"], &fields["answeredBy"], &fields["answeredAt"]],
        [&json!(first), &json!("approved"), &json!("ana"), &json!(2_000)]
    );
    clock.set(3_000);
    let again = block_on(desk.answer(&first, answer("ana", json!({ "answer": "approved" }))));
    assert_eq!(again.expect("answered"), approved);
    let conflict = AnswerOutcome::Conflict { record: stored.clone() };
    let denied = json!({ "answer": "denied", "reason": "No." });
    assert_eq!(block_on(desk.answer(&first, answer("bob", denied))).expect("ok"), conflict);
    // The same answer from another reviewer is not a repeat: the first reviewer's stands.
    let other = block_on(desk.answer(&first, answer("bob", json!({ "answer": "approved" }))));
    assert_eq!(other.expect("ok"), conflict);

    clock.set(61_000); // the second request's expiresAt: 1_000 + 60_000
    let late = block_on(desk.answer(&second, answer("ana", json!({ "answer": "approved" }))));
    let AnswerOutcome::Expired { record } = late.expect("answered") else { panic!("expired") };
    assert_eq!(record.request_id, second);
    assert_eq!(serde_json::to_value(record.status).expect("JSON"), "expired");
    let read = block_on(desk.get(&second)).expect("read").expect("a record");
    assert_eq!(serde_json::to_value(read.status).expect("JSON"), "expired");
    let missing =
        block_on(desk.answer("no-such-request", answer("ana", json!({ "answer": "approved" }))));
    assert_eq!(missing.expect("answered"), AnswerOutcome::Missing);
}

/// given a reviewer who approves with an edited input, when the run resumes, then the record is
/// edited, the same edit in another key order is a repeat, any other edit is a conflict, and the
/// tool runs with the edited input
#[test]
fn an_edited_approval_runs_the_tool_with_the_edit() {
    let sent = Arc::default();
    let bank = bank(&sent, 1);
    let desk = desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let events = collect(bank.run("Pay ACME.", RunOptions::default()));
    block_on(desk.record(&events, &RecordOptions::new(["ana"], 60_000))).expect("ok");
    let request_id = request_ids(&events).remove(0);

    let edit = json!({ "to": "ACME", "amount": 90 });
    let approved = json!({ "answer": "approved", "input": edit });
    let edited = block_on(desk.answer(&request_id, answer("ana", approved))).expect("ok");
    let AnswerOutcome::Ok { record } = &edited else { panic!("ok") };
    assert_eq!(serde_json::to_value(record.status).expect("JSON"), "edited");
    assert_eq!(record.edited_input, Some(edit.clone()));
    let reordered: Value =
        serde_json::from_str(r#"{"answer":"approved","input":{"amount":90,"to":"ACME"}}"#)
            .expect("JSON");
    assert_eq!(block_on(desk.answer(&request_id, answer("ana", reordered))).expect("ok"), edited);
    // Any other edit, even one that only adds a field, is a different answer.
    for other in [
        json!({ "answer": "approved", "input": { "to": "ACME", "amount": 90, "memo": "March" } }),
        json!({ "answer": "approved" }),
    ] {
        let outcome = block_on(desk.answer(&request_id, answer("ana", other.clone()))).expect("ok");
        let AnswerOutcome::Conflict { record } = outcome else { panic!("conflict: {other}") };
        assert_eq!(record.edited_input, Some(edit.clone()));
    }

    let ready = block_on(desk.resume_options(&run_id_of(&events), None)).expect("read");
    resume(&bank, &ready);
    assert_eq!(inputs(&sent), [edit]);
}

/// given one request denied with a reason and one without, when the run resumes, then neither tool
/// call runs and the model receives each denial, with the reason when there is one
#[test]
fn denials_reach_the_model_with_their_reason() {
    let sent = Arc::default();
    let bank = bank(&sent, 2);
    let desk = desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let events = collect(bank.run("Pay ACME twice.", RunOptions::default()));
    block_on(desk.record(&events, &RecordOptions::new(["ana"], 60_000))).expect("ok");
    let [first, second] = <[String; 2]>::try_from(request_ids(&events)).expect("two requests");

    let reason = json!({ "answer": "denied", "reason": "Duplicate invoice." });
    block_on(desk.answer(&first, answer("ana", reason))).expect("ok");
    let denied =
        block_on(desk.answer(&second, answer("ana", json!({ "answer": "denied" })))).expect("ok");
    let AnswerOutcome::Ok { record } = denied else { panic!("ok") };
    assert_eq!(serde_json::to_value(record.status).expect("JSON"), "denied");
    assert_eq!(record.reason, None);

    let ready = block_on(desk.resume_options(&run_id_of(&events), None)).expect("read");
    let outputs: Vec<_> = results(&resume(&bank, &ready))
        .into_iter()
        .map(|result| (result.kind, result.output))
        .collect();
    assert_eq!(
        outputs[0],
        (ToolResultKind::Denied, json!({ "code": "denied", "message": "Duplicate invoice." }))
    );
    assert_eq!(outputs[1].0, ToolResultKind::Denied);
    assert_eq!(outputs[1].1["code"], "denied");
    assert_eq!(outputs.len(), 2);
    assert!(inputs(&sent).is_empty());
}

/// given two reviewers who click at the same time, when their answers race, then the same answer
/// twice is ok twice and different answers give one ok and one conflict
#[test]
fn racing_answers() {
    let desk = desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let events = collect(bank(&Arc::default(), 2).run("Pay ACME twice.", RunOptions::default()));
    block_on(desk.record(&events, &RecordOptions::new(["ana", "bob"], 60_000))).expect("ok");
    let [first, second] = <[String; 2]>::try_from(request_ids(&events)).expect("two requests");

    let approved = || json!({ "answer": "approved" });
    let (a, b) = block_on(join(
        desk.answer(&first, answer("ana", approved())),
        desk.answer(&first, answer("ana", approved())),
    ));
    assert_eq!([kind(&a.expect("ok")), kind(&b.expect("ok"))], [json!("ok"), json!("ok")]);
    let (a, b) = block_on(join(
        desk.answer(&second, answer("ana", approved())),
        desk.answer(&second, answer("bob", json!({ "answer": "denied" }))),
    ));
    assert_eq!([kind(&a.expect("ok")), kind(&b.expect("ok"))], [json!("ok"), json!("conflict")]);
}
