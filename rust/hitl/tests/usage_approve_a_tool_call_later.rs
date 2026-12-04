// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/approve-a-tool-call-later.test.ts
//!
//! Task: pause a run before a tool call that needs a human, record its requests, and resume the
//! run exactly once when every request is answered. This file shows several requests, a run that
//! asks again, the agent check, giving a claim back, and the types an application writes against.

mod support;

use futures::executor::block_on;
use futures::future::join;
use lugos_core::{
    AgentEvent, ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalWrite, RunOptions,
};
use lugos_hitl::{
    AnswerInput, ApprovalDesk, DeskOptions, RecordOptions, ResumeReadiness, create_approvals,
    memory_approval_store,
};
use lugos_testing::{fake_model, fixed_clock};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    Stub, agent, answer, collect, inputs, interrupts, is_config_error, readiness_json, requests,
    state_of, turn,
};

const HOUR: u64 = 3_600_000;

fn calls(names: &[&str]) -> Vec<lugos_core::ModelStreamPart> {
    let mut parts: Vec<Value> = names
        .iter()
        .enumerate()
        .map(|(index, name)| json!({ "type": "tool-call", "callId": format!("call-{}", index + 1), "name": name, "input": "{}" }))
        .collect();
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    turn(Value::Array(parts))
}

fn reply(text: &str) -> Vec<lugos_core::ModelStreamPart> {
    turn(
        json!([{ "type": "text-delta", "delta": text }, { "type": "finish", "finishReason": { "unified": "stop" } }]),
    )
}

/// The tools of the operations agent, each recording that it ran in `ran`.
fn guarded(names: &[&str], ran: &Arc<Mutex<Vec<Value>>>) -> Vec<Arc<dyn lugos_core::Tool>> {
    names
        .iter()
        .map(|name| {
            let mut tool = Stub::new(name).recording(ran);
            tool.output = json!(name);
            tool.tool()
        })
        .collect()
}

/// The names of the tools that ran, from what each returned.
fn ran(inputs_of: &Arc<Mutex<Vec<Value>>>) -> usize {
    inputs(inputs_of).len()
}

fn ops(
    turns: Vec<Vec<lugos_core::ModelStreamPart>>,
    tools: Vec<Arc<dyn lugos_core::Tool>>,
    prefix: &str,
) -> lugos_core::Agent {
    agent("ops", tools, Arc::new(fake_model(turns)), 6, prefix)
}

fn approved(actor: &str) -> AnswerInput {
    answer(actor, json!({ "answer": "approved" }))
}

/// FR-H4: given a run interrupted for two tool calls, when one is answered, then both, then the
/// resumed run asks again, then resumeOptions lists what is still pending, gives the resume options
/// once (a concurrent resumeOptions gets claimed), and waits for the new request only
#[test]
fn a_run_resumes_once_every_request_is_answered() {
    let ran_inputs = Arc::default();
    let tools = guarded(&["restart_db", "flush_cache", "notify_team"], &ran_inputs);
    let ops = ops(
        vec![calls(&["restart_db", "flush_cache"]), calls(&["notify_team"]), reply("Done.")],
        tools,
        "ops-",
    );
    // The desk's dependencies, and how long requests stay answerable, are the application's.
    let options =
        DeskOptions::new(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let desk: ApprovalDesk = create_approvals(options).expect("a valid desk");
    let recording = RecordOptions::new(["oncall"], HOUR);

    let events =
        collect(ops.run("Restart the database, then tell the team.", RunOptions::default()));
    assert!(matches!(
        events.last(),
        Some(AgentEvent::RunFinished { stop_reason: lugos_core::StopReason::Interrupted, .. })
    ));
    let writes = block_on(desk.record(&events, &recording)).expect("recorded");
    assert!(writes.iter().all(|write| matches!(write, ApprovalWrite::Ok(_))) && writes.len() == 2);
    let ids: Vec<String> = requests(&events).into_iter().map(|r| r.request_id).collect();
    let run_id = state_of(&events).run_id;

    // An answer always names the human who gave it.
    block_on(desk.answer(&ids[0], approved("ana"))).expect("answered");
    let waiting = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Pending { pending } = &waiting else { panic!("pending") };
    assert_eq!(
        pending.iter().map(|r| (&r.request_id, r.status)).collect::<Vec<_>>(),
        [(&ids[1], ApprovalStatus::Pending)]
    );

    block_on(desk.answer(&ids[1], approved("ana"))).expect("answered");
    // Only a ready answer carries the state to resume and the claimed version.
    let ready = block_on(desk.resume_options(&run_id, None)).expect("read");
    let again = support::resume(&ops, &ready);
    assert_eq!(ran(&ran_inputs), 2);

    block_on(desk.record(&again, &recording)).expect("recorded");
    let notify = requests(&again).remove(0).request_id;
    let waiting = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Pending { pending } = &waiting else { panic!("pending") };
    assert_eq!(
        pending.iter().map(|r: &ApprovalRecord| r.request_id.clone()).collect::<Vec<_>>(),
        [notify.clone()]
    );

    block_on(desk.answer(&notify, approved("ana"))).expect("answered");
    let (a, b) =
        block_on(join(desk.resume_options(&run_id, None), desk.resume_options(&run_id, None)));
    let both = [a.expect("read"), b.expect("read")];
    assert_eq!(both.iter().filter(|r| matches!(r, ResumeReadiness::Ready { .. })).count(), 1);
    let refused: Vec<_> = both
        .iter()
        .filter(|r| !matches!(r, ResumeReadiness::Ready { .. }))
        .map(readiness_json)
        .collect();
    assert_eq!(refused, [json!({ "ready": false, "reason": "claimed" })]);
}

/// given a run recorded by agent "ops", when another agent asks for its resume options, then it
/// reads as missing and stays unclaimed, runAgent names "ops", and "ops" still resumes it
#[test]
fn another_agent_reads_the_run_as_missing() {
    let ops = ops(
        vec![calls(&["restart_db"]), reply("Restarted.")],
        guarded(&["restart_db"], &Arc::default()),
        "ops-",
    );
    let desk = support::desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let asked = interrupts(&collect(ops.run("Restart the database.", RunOptions::default())));
    block_on(desk.record(&asked, &RecordOptions::new(["oncall"], HOUR))).expect("recorded");
    let request_id = requests(&asked).remove(0).request_id;
    let run_id = state_of(&asked).run_id;

    // While the request is pending, and after its answer: another agent learns nothing.
    let missing = json!({ "ready": false, "reason": "missing" });
    assert_eq!(
        readiness_json(&block_on(desk.resume_options(&run_id, Some("billing"))).expect("read")),
        missing
    );
    block_on(desk.answer(&request_id, approved("ana"))).expect("answered");
    assert_eq!(
        readiness_json(&block_on(desk.resume_options(&run_id, Some("billing"))).expect("read")),
        missing
    );
    assert_eq!(block_on(desk.run_agent(&run_id)).expect("read").as_deref(), Some("ops"));
    assert_eq!(block_on(desk.run_agent("no-such-run")).expect("read"), None);
    assert_eq!(
        readiness_json(&block_on(desk.resume_options("no-such-run", None)).expect("read")),
        missing
    );

    let ready = block_on(desk.resume_options(&run_id, Some("ops"))).expect("read");
    let ResumeReadiness::Ready { approvals, .. } = &ready else { panic!("ready") };
    assert_eq!(
        serde_json::to_value(&approvals[&request_id]).expect("JSON"),
        json!({ "answer": "approved" })
    );
}

/// given a claimed run whose resume could not start, when the claim is released with its version,
/// then the same answers can be claimed again; a release with any other version changes nothing
#[test]
fn a_released_claim_can_be_claimed_again() {
    let ops = ops(vec![calls(&["restart_db"])], guarded(&["restart_db"], &Arc::default()), "ops-");
    let desk = support::desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let asked = interrupts(&collect(ops.run("Restart the database.", RunOptions::default())));
    block_on(desk.record(&asked, &RecordOptions::new(["oncall"], HOUR))).expect("recorded");
    block_on(desk.answer(&requests(&asked)[0].request_id, approved("ana"))).expect("answered");
    let run_id = state_of(&asked).run_id;

    let claimed = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Ready { version, .. } = &claimed else { panic!("claimed") };
    // Say agent.resume failed here (a missing model key, a full queue): nothing ran.
    block_on(desk.release(&run_id, version + 1)).expect("released");
    let still = block_on(desk.resume_options(&run_id, None)).expect("read");
    assert_eq!(readiness_json(&still), json!({ "ready": false, "reason": "claimed" }));

    block_on(desk.release(&run_id, *version)).expect("released");
    let again = block_on(desk.resume_options(&run_id, None)).expect("read");
    let (mut was, mut is) = (readiness_json(&claimed), readiness_json(&again));
    for readiness in [&mut was, &mut is] {
        readiness.as_object_mut().map(|object| object.remove("version"));
    }
    assert_eq!(is, was);
    block_on(desk.release("no-such-run", 1)).expect("released");
}

/// given events without an interrupt, or the interrupts of two runs, when they are recorded, then
/// nothing is stored for the first and the second throws LugosConfigError
#[test]
fn recording_no_interrupt_or_two_runs() {
    let store = Arc::new(memory_approval_store());
    let desk = support::desk(store.clone(), Arc::new(fixed_clock(1_000, 0)));
    let run = |prefix: &str| {
        let ops =
            ops(vec![calls(&["restart_db"])], guarded(&["restart_db"], &Arc::default()), prefix);
        collect(ops.run("Restart the database.", RunOptions::default()))
    };
    let (one, two) = (run("one-"), run("two-"));

    let quiet: Vec<_> =
        one.iter().filter(|e| !matches!(e, AgentEvent::Interrupt { .. })).cloned().collect();
    assert!(
        block_on(desk.record(&quiet, &RecordOptions::new(["oncall"], HOUR)))
            .expect("ok")
            .is_empty()
    );
    assert_eq!(store.to_json(), lugos_hitl::MemoryApprovalStoreJson::default());
    let both: Vec<_> = interrupts(&one).into_iter().chain(interrupts(&two)).collect();
    let error = block_on(desk.record(&both, &RecordOptions::new(Vec::<String>::new(), HOUR)))
        .expect_err("refused");
    assert!(is_config_error(&error), "{error}");
}

/// given a run whose second request was never recorded, or whose stored record belongs to another
/// run, when the first is approved and the run resumes, then the other resumes as denied, never
/// approved, and its tool does not run
#[test]
fn an_unrecorded_request_resumes_as_denied() {
    let ran_inputs = Arc::default();
    let tools = guarded(&["restart_db", "flush_cache"], &ran_inputs);
    let ops =
        ops(vec![calls(&["restart_db", "flush_cache"]), reply("Restarted only.")], tools, "ops-");
    let desk = support::desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let asked = interrupts(&collect(ops.run("Restart and flush.", RunOptions::default())));
    let (restart, flush) = (asked[0].clone(), asked[1].clone());
    let [restart_id, flush_id] = <[String; 2]>::try_from(
        requests(&asked).into_iter().map(|r| r.request_id).collect::<Vec<_>>(),
    )
    .expect("two");
    let run_id = state_of(&asked).run_id;

    // Only the first interrupt is recorded: the application lost the second one.
    block_on(desk.record(&[restart.clone()], &RecordOptions::new(["oncall"], HOUR)))
        .expect("recorded");
    block_on(desk.answer(&restart_id, approved("ana"))).expect("answered");
    let ready = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Ready { approvals, .. } = &ready else { panic!("ready") };
    assert_eq!(serde_json::to_value(&approvals[&restart_id]).expect("JSON")["answer"], "approved");
    assert_eq!(serde_json::to_value(&approvals[&flush_id]).expect("JSON")["answer"], "denied");
    support::resume(&ops, &ready);
    assert_eq!(inputs(&ran_inputs).len(), 1);

    // A record approved under the same requestId, but for another run or another tool call, as a
    // faulty import could leave it, does not count either: record cannot replace it (conflict).
    for owner in
        [json!({ "runId": "another-run" }), json!({ "runId": run_id, "callId": "another-call" })]
    {
        let other = Arc::new(memory_approval_store());
        let mut approved_record = json!({ "requestId": flush_id, "assignees": [], "createdAt": 0, "expiresAt": HOUR, "status": "approved", "version": 1 });
        for (key, value) in owner.as_object().into_iter().flatten() {
            approved_record[key] = value.clone();
        }
        block_on(other.put(support::from_json(approved_record))).expect("put");
        let second = support::desk(other, Arc::new(fixed_clock(1_000, 0)));
        let writes = block_on(
            second.record(&[restart.clone(), flush.clone()], &RecordOptions::new(["oncall"], HOUR)),
        )
        .expect("ok");
        assert!(matches!(writes.as_slice(), [ApprovalWrite::Ok(_), ApprovalWrite::Conflict(_)]));
        block_on(second.answer(&restart_id, approved("ana"))).expect("answered");
        let ready = block_on(second.resume_options(&run_id, None)).expect("read");
        let ResumeReadiness::Ready { approvals, .. } = &ready else { panic!("ready: {owner}") };
        assert_eq!(
            serde_json::to_value(&approvals[&flush_id]).expect("JSON")["answer"],
            "denied",
            "{owner}"
        );
    }
}
