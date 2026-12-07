// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/audit.test.ts
//!
//! FR-GOV13 to FR-GOV16 (ADR 0017, section 6): the audited agent, the audited desk, the
//! fail-closed sink and the content of entries. The reference's inner agent that records its
//! first pull is here a model that records the entries held at its first model call, which a
//! resume's first pull reaches before any other entry.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalWrite, Approvals, BoxError, Clock, LugosError, ModelStreamPart, RunOptions,
    RunStore, Tool,
};
use lugos_governance::{
    AuditContent, AuditEntry, AuditOptions, AuditedDesk, ManagedConversationStoreShape, audited,
    audited_agent, audited_desk,
};
use lugos_hitl::{
    AnswerOutcome, ApprovalDesk, AskToolOptions, LifecycleShape, PruneQueryShape, RecordOptions,
    ResumeReadiness, ScopeShape, ask_tool,
};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use support::{
    DAY, MovableClock, asked, call_turn, clear, collect, conversations, deny_wipe, desk_world,
    entries, error_code, exchange, fixed, from_json, interrupts, keeping, recorded_agent,
    recording, scripted, text_turn, value, wipe, write_tool,
};

const AT: u64 = 7_000;

fn tools() -> Vec<Arc<dyn Tool>> {
    vec![write_tool("send"), wipe()]
}

/// The type, outcome, actor and code of each entry.
fn summary(kept: &[AuditEntry]) -> Vec<Value> {
    kept.iter()
        .map(|entry| {
            json!({ "type": entry.kind, "outcome": entry.outcome, "actor": entry.actor, "code": entry.code })
        })
        .collect()
}

/// FR-GOV13: given an audited agent with a write tool needing approval and a beforeTool hook
/// denying a second tool, resumed twice through an inner agent that records its first pull, and
/// a second agent whose model fails, when they run, then each auditable event gives one entry in
/// event order, a resume's run.started and approval.applied come before the first pull, and the
/// failed run ends with run.ended error and the error's code
#[test]
fn audited_agent_entries() {
    let clock = MovableClock::new(1_000);
    let (mut audit, kept) = keeping(fixed(AT));
    audit.actor = Some("u0".to_owned());
    let agent = scripted(
        tools(),
        vec![call_turn(&["send", "wipe"], "{}")],
        clock.clone(),
        "a-",
        vec![deny_wipe("R-hook")],
    );
    let first = audited_agent(agent, audit.clone());
    let events = collect(first.run("Send it.", RunOptions::default()).expect("runs"));
    let (request_id, state) = asked(&interrupts(&events)[0]);
    let run_id = state.run_id.clone();
    let who = json!({ "at": AT, "actor": "u0", "agent": "assistant", "runId": run_id });
    let with = |fields: Value| {
        let mut merged = who.clone();
        merged
            .as_object_mut()
            .expect("an object")
            .extend(fields.as_object().expect("an object").clone());
        merged
    };
    let lines: Vec<Value> = entries(&kept).iter().map(value).collect();
    assert_eq!(
        lines,
        vec![
            with(json!({ "type": "run.started", "resumed": false })),
            with(json!({ "type": "hook.decision", "hook": "beforeTool", "outcome": "deny" })),
            with(json!({
                "type": "approval.raised", "requestId": request_id, "callId": "call-1",
                "toolName": "send", "effect": "write",
            })),
            with(json!({ "type": "run.ended", "outcome": "interrupted" })),
        ]
    );
    let order: Vec<&str> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Decision { .. } => Some("hook.decision"),
            AgentEvent::Interrupt { .. } => Some("approval.raised"),
            _ => None,
        })
        .collect();
    let kinds: Vec<String> = entries(&kept)[1..3].iter().map(|entry| entry.kind.clone()).collect();
    assert_eq!(kinds, order);

    let answers = [
        (json!({ "answer": "approved", "input": { "to": "edited" } }), "edited"),
        (json!({ "answer": "denied", "reason": "R-7" }), "denied"),
    ];
    for (index, (answer, outcome)) in answers.into_iter().enumerate() {
        clear(&kept);
        let pulls = Arc::default();
        let inner = recorded_agent(
            tools(),
            vec![text_turn("Done.")],
            clock.clone(),
            &format!("r{index}-"),
            &kept,
            &pulls,
        );
        let approvals: Approvals = from_json(json!({ request_id.clone(): answer }));
        let resumed = audited_agent(inner, audit.clone());
        let handle = resumed.resume(&state, approvals, RunOptions::default()).expect("resumes");
        let result = block_on(handle.result());
        assert_eq!(json!(result.stop_reason), json!("end"));
        assert_eq!(*pulls.lock().expect("unpoisoned"), vec![2]);
        let lines: Vec<Value> = entries(&kept).iter().map(value).collect();
        assert_eq!(
            lines[..2],
            [
                with(json!({ "type": "run.started", "resumed": true })),
                with(json!({
                    "type": "approval.applied", "requestId": request_id, "callId": "call-1",
                    "toolName": "send", "effect": "write", "outcome": outcome,
                })),
            ]
        );
        assert_eq!(lines.last(), Some(&with(json!({ "type": "run.ended", "outcome": "end" }))));
        assert_eq!(entries(&kept).iter().filter(|entry| entry.kind == "run.started").count(), 1);
    }

    clear(&kept);
    let broken: ModelStreamPart = from_json(json!({
        "type": "error", "error": { "name": "LugosError", "message": "busy", "code": "overloaded" },
    }));
    let failing = audited_agent(scripted(tools(), vec![vec![broken]], clock, "f-", vec![]), audit);
    let failed = collect(failing.run("Hi.", RunOptions::default()).expect("runs"));
    let code = error_code(&failed);
    assert!(code.is_some());
    let last = entries(&kept).last().cloned().expect("an entry");
    assert_eq!((last.kind.as_str(), last.outcome.as_deref()), ("run.ended", Some("error")));
    assert_eq!(last.code, code);
    assert!(entries(&kept).iter().all(|entry| entry.at == AT));
}

/// What the session's desk does, audited or not.
trait Desk: Send + Sync {
    fn durable(&self) -> Arc<dyn lugos_core::SavePort>;
    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>>;
    fn answer<'a>(
        &'a self,
        id: &'a str,
        input: Value,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>>;
    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>>;
    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>>;
}

impl Desk for ApprovalDesk {
    fn durable(&self) -> Arc<dyn lugos_core::SavePort> {
        self.durable_run().expect("durable")
    }
    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>> {
        async move { ApprovalDesk::record(self, events, &options).await }.boxed()
    }
    fn answer<'a>(
        &'a self,
        id: &'a str,
        input: Value,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>> {
        ApprovalDesk::answer(self, id, from_json(input)).boxed()
    }
    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>> {
        ApprovalDesk::resume_options(self, run_id, None).boxed()
    }
    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>> {
        ApprovalDesk::release(self, run_id, version).boxed()
    }
}

impl Desk for AuditedDesk {
    fn durable(&self) -> Arc<dyn lugos_core::SavePort> {
        self.durable_run().expect("durable")
    }
    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>> {
        async move { AuditedDesk::record(self, events, &options).await }.boxed()
    }
    fn answer<'a>(
        &'a self,
        id: &'a str,
        input: Value,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>> {
        AuditedDesk::answer(self, id, from_json(input)).boxed()
    }
    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>> {
        AuditedDesk::resume_options(self, run_id, None).boxed()
    }
    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>> {
        AuditedDesk::release(self, run_id, version).boxed()
    }
}

fn record_options(assignees: &[&str], ttl_ms: u64, asker: &str) -> RecordOptions {
    let mut options = RecordOptions::new(assignees.iter().copied(), ttl_ms);
    options.asker = Some(asker.to_owned());
    options
}

fn writes_json(writes: &[ApprovalWrite]) -> Value {
    let each = writes.iter().map(|write| match write {
        ApprovalWrite::Ok(record) => json!({ "kind": "ok", "record": record }),
        ApprovalWrite::Conflict(record) => json!({ "kind": "conflict", "record": record }),
    });
    Value::Array(each.collect())
}

fn readiness_json(readiness: &ResumeReadiness) -> Value {
    match readiness {
        ResumeReadiness::Ready { resume, approvals, version, .. } => {
            json!({ "ready": true, "resume": resume, "approvals": approvals, "version": version })
        }
        ResumeReadiness::Pending { pending } => json!({ "ready": false, "pending": pending }),
        other => json!({ "ready": false, "other": format!("{:?}", std::mem::discriminant(other)) }),
    }
}

/// FR-GOV14's session on a durable desk, through `wrap`: requests p and q recorded by u0, e by
/// u0 with a short expiry, an elicitation by u1; then answers, a refused resume, the last
/// answers, a claim and its release. Returns every value the desk returned, and the run's id.
fn desk_session(wrap: impl FnOnce(Arc<ApprovalDesk>) -> Arc<dyn Desk>) -> (Vec<Value>, String) {
    let clock = MovableClock::new(1_000);
    let world = desk_world(clock.clone());
    let desk = wrap(world.desk);
    let form = json!({ "type": "object", "properties": { "answer": { "type": "string" } } });
    let mut reply: Vec<Value> = ["p", "q", "e"]
        .iter()
        .map(|name| json!({ "type": "tool-call", "callId": format!("call-{name}"), "name": name, "input": "{}" }))
        .collect();
    let ask = json!({ "message": "Which one?", "requestedSchema": form }).to_string();
    reply.push(json!({ "type": "tool-call", "callId": "call-ask", "name": "ask", "input": ask }));
    reply.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    let tools = vec![
        write_tool("p"),
        write_tool("q"),
        write_tool("e"),
        ask_tool(AskToolOptions::default()),
    ];
    let agent =
        scripted(tools, vec![from_json(Value::Array(reply))], clock.clone(), "run-", vec![]);
    let mut options = RunOptions::default();
    options.durable = Some(desk.durable());
    let asked_events = interrupts(&collect(agent.run("Do it.", options).expect("runs")));
    let by_call = |name: &str| -> (Vec<AgentEvent>, String) {
        let found: Vec<AgentEvent> = asked_events
            .iter()
            .filter(|event| matches!(event, AgentEvent::Interrupt { request, .. } if request.call.as_ref().is_some_and(|call| call.name == name)))
            .cloned()
            .collect();
        let id = asked(&found[0]).0;
        (found, id)
    };
    let (p, q, e, ask) = (by_call("p"), by_call("q"), by_call("e"), by_call("ask"));
    let run_id = asked(&asked_events[0]).1.run_id;
    block_on(async {
        let both: Vec<AgentEvent> = [p.0.clone(), q.0.clone()].concat();
        let mut results = vec![
            writes_json(
                &desk
                    .record(&both, record_options(&["u1", "u2"], DAY, "u0"))
                    .await
                    .expect("recorded"),
            ),
            writes_json(
                &desk.record(&e.0, record_options(&["u1"], 10, "u0")).await.expect("recorded"),
            ),
            writes_json(
                &desk.record(&ask.0, record_options(&[], DAY, "u1")).await.expect("recorded"),
            ),
        ];
        clock.set(2_000);
        let answers = [
            (&p.1, json!({ "actor": "u1", "answer": "approved" })),
            (&p.1, json!({ "actor": "u2", "answer": "denied" })),
            (&e.1, json!({ "actor": "u1", "answer": "approved" })),
            (&ask.1, json!({ "actor": "u2", "answer": "approved", "content": { "answer": "x" } })),
            (&q.1, json!({ "actor": "u1", "answer": "denied", "action": "cancel" })),
        ];
        for (id, input) in answers {
            results.push(json!(desk.answer(id, input).await.expect("answered")));
        }
        results.push(json!(
            desk.answer("unknown", json!({ "actor": "u1", "answer": "approved" }))
                .await
                .expect("answered")
        ));
        results.push(readiness_json(&desk.resume_options(&run_id).await.expect("read")));
        results.push(json!(
            desk.answer(&q.1, json!({ "actor": "u1", "answer": "approved" }))
                .await
                .expect("answered")
        ));
        let decline = json!({ "actor": "u1", "answer": "denied", "action": "decline" });
        results.push(json!(desk.answer(&ask.1, decline).await.expect("answered")));
        let ready = desk.resume_options(&run_id).await.expect("read");
        let ResumeReadiness::Ready { version, .. } = &ready else { panic!("not ready") };
        results.push(readiness_json(&ready));
        desk.release(&run_id, *version).await.expect("released");
        (results, run_id)
    })
}

/// FR-GOV14: given an audited durable desk, requests p and q recorded by u0, e past its expiry
/// and an elicitation recorded by u1, when they are answered, refused, resumed and released,
/// then the sink receives approval.requested, approval.answered for every answer refused or not,
/// resume.refused, run.claimed and run.released in call order, and the desk returns what the
/// unwrapped desk returns
#[test]
fn audited_desk_entries() {
    let (audit, kept) = keeping(fixed(AT));
    let (audited_results, run_id) = desk_session(|desk| Arc::new(audited_desk(desk, audit)));
    let (plain, _) = desk_session(|desk| desk);
    assert_eq!(audited_results, plain);
    let mut expected: Vec<Value> = ["u0", "u0", "u0", "u1"]
        .iter()
        .map(|actor| json!({ "type": "approval.requested", "outcome": "ok", "actor": actor, "code": null }))
        .collect();
    for (outcome, actor) in [
        ("approved", "u1"),
        ("conflict", "u2"),
        ("expired", "u1"),
        ("forbidden", "u2"),
        ("invalid", "u1"),
        ("missing", "u1"),
    ] {
        expected.push(json!({ "type": "approval.answered", "outcome": outcome, "actor": actor, "code": null }));
    }
    expected.extend([
        json!({ "type": "resume.refused", "outcome": null, "actor": null, "code": "pending" }),
        json!({ "type": "approval.answered", "outcome": "approved", "actor": "u1", "code": null }),
        json!({ "type": "approval.answered", "outcome": "denied", "actor": "u1", "code": "decline" }),
        json!({ "type": "run.claimed", "outcome": null, "actor": null, "code": null }),
        json!({ "type": "run.released", "outcome": null, "actor": null, "code": null }),
    ]);
    assert_eq!(summary(&entries(&kept)), expected);
    let run_ids: Vec<Option<String>> = entries(&kept)
        .iter()
        .filter(|entry| entry.kind.starts_with('r'))
        .map(|entry| entry.run_id.clone())
        .collect();
    assert_eq!(run_ids, vec![Some(run_id); 3]);
}

/// A sink that accepts each entry only after the future was polled once more.
fn slow_sink(accepted: Arc<Mutex<Vec<AuditEntry>>>) -> AuditOptions {
    AuditOptions::new(
        move |entry: AuditEntry| {
            let accepted = Arc::clone(&accepted);
            async move {
                let mut yielded = false;
                future::poll_fn(|context| {
                    if yielded {
                        return std::task::Poll::Ready(());
                    }
                    yielded = true;
                    context.waker().wake_by_ref();
                    std::task::Poll::Pending
                })
                .await;
                accepted.lock().expect("unpoisoned").push(entry);
                Ok(())
            }
            .boxed()
        },
        fixed(0),
    )
}

/// FR-GOV15: given sinks that reject on (a) a resume’s approval.applied under a durable desk,
/// (b) a durable run’s hook.decision, (c) run.claimed and (d) approval.answered, and then a sink
/// that resolves after a delay, when each is audited, then (a) the inner run is never pulled and
/// ends audit_failed, (b) the inner run is aborted and drained, (c) and (d) reject with
/// audit_failed, the claim released and the answer kept, and no event is yielded before its
/// entry is accepted
#[test]
fn fail_closed_sink() {
    // (a) A resume refused before its first pull: nothing runs, and the claim can be released.
    let clock = MovableClock::new(1_000);
    let world = desk_world(clock.clone());
    let executed = Arc::new(Mutex::new(Vec::new()));
    let send: Arc<dyn Tool> = Arc::new(support::WriteTool {
        name: "send".to_owned(),
        approval: true,
        executed: executed.clone(),
    });
    let tools = vec![send, wipe()];
    let mut options = RunOptions::default();
    options.durable = Some(world.desk.durable_run().expect("durable"));
    let agent =
        scripted(tools.clone(), vec![call_turn(&["send"], "{}")], clock.clone(), "a-", vec![]);
    let asked_events = interrupts(&collect(agent.run("Send.", options).expect("runs")));
    let (request_id, state) = asked(&asked_events[0]);
    let run_id = state.run_id.clone();
    block_on(async {
        world
            .desk
            .record(&asked_events, &RecordOptions::new(["ana"], DAY))
            .await
            .expect("recorded");
        world
            .desk
            .answer(&request_id, from_json(json!({ "actor": "ana", "answer": "approved" })))
            .await
            .expect("answered");
        let ResumeReadiness::Ready { resume, approvals, version, durable } =
            world.desk.resume_options(&run_id, None).await.expect("read")
        else {
            panic!("not ready")
        };
        let (refusing, kept) = recording(clock.clone(), |entry| entry.kind == "approval.applied");
        let pulls = Arc::default();
        let inner = recorded_agent(
            tools.clone(),
            vec![text_turn("Done.")],
            clock.clone(),
            "b-",
            &kept,
            &pulls,
        );
        let mut options = RunOptions::default();
        options.durable = durable;
        let handle =
            audited_agent(inner, refusing).resume(&resume, approvals, options).expect("resumes");
        let outer: Vec<AgentEvent> = handle.collect().await;
        assert_eq!(outer.len(), 2);
        assert!(
            matches!(&outer[0], AgentEvent::RunStarted { run_id: id, agent, .. } if *id == run_id && agent == "assistant")
        );
        assert_eq!(error_code(&outer).as_deref(), Some("audit_failed"));
        assert_eq!(
            lugos_core::RunResult::from_events(&outer)
                .error
                .and_then(|error| error.code)
                .as_deref(),
            Some("audit_failed")
        );
        assert!(pulls.lock().expect("unpoisoned").is_empty());
        assert!(executed.lock().expect("unpoisoned").is_empty());
        world.desk.release(&run_id, version).await.expect("released");
        let again = world.desk.resume_options(&run_id, None).await.expect("read");
        assert!(matches!(again, ResumeReadiness::Ready { .. }));
    });

    // (b) A hook decision refused during a durable run: the inner run is aborted and drained.
    let b = desk_world(clock.clone());
    let (refusing, _) = recording(clock.clone(), |entry| entry.kind == "hook.decision");
    let agent = scripted(
        tools.clone(),
        vec![call_turn(&["wipe"], "{}"), text_turn("Done.")],
        clock.clone(),
        "c-",
        vec![deny_wipe("R-hook")],
    );
    let mut options = RunOptions::default();
    options.durable = Some(b.desk.durable_run().expect("durable"));
    let yielded = collect(audited_agent(agent, refusing).run("Wipe.", options).expect("runs"));
    let AgentEvent::RunStarted { run_id: started, .. } = &yielded[0] else {
        panic!("no run.started")
    };
    assert!(
        !yielded.iter().any(|event| matches!(
            event,
            AgentEvent::Decision { .. } | AgentEvent::ToolResult { .. }
        ))
    );
    assert_eq!(error_code(&yielded).as_deref(), Some("audit_failed"));
    let record =
        block_on(RunStore::load(b.runs.as_ref(), started)).expect("loaded").expect("a record");
    assert_eq!(json!(record.status), json!("ended"));
    assert_eq!(json!(record.end)["stopReason"], json!("aborted"));

    // (c) and (d): the desk's claim is released, the answer stands.
    let c = desk_world(clock.clone());
    let mut options = RunOptions::default();
    options.durable = Some(c.desk.durable_run().expect("durable"));
    let agent = scripted(tools, vec![call_turn(&["send"], "{}")], clock.clone(), "d-", vec![]);
    let second = interrupts(&collect(agent.run("Send.", options).expect("runs")));
    let (request_id, state) = asked(&second[0]);
    let (claim_refused, _) = recording(clock.clone(), |entry| entry.kind == "run.claimed");
    let (answer_refused, _) = recording(clock.clone(), |entry| entry.kind == "approval.answered");
    let claiming = audited_desk(c.desk.clone(), claim_refused);
    let answering = audited_desk(c.desk.clone(), answer_refused);
    block_on(async {
        claiming.record(&second, &RecordOptions::new(["ana"], DAY)).await.expect("recorded");
        let refused = answering
            .answer(&request_id, from_json(json!({ "actor": "ana", "answer": "approved" })))
            .await
            .expect_err("refused");
        let failure = support::audit_failure(&refused).expect("audit_failed");
        assert_eq!(failure.code(), "audit_failed");
        assert_eq!(failure.0.to_string(), "sink down");
        let stored = c.desk.get(&request_id).await.expect("read").expect("a record");
        assert_eq!(
            (json!(stored.status), stored.answered_by.as_deref()),
            (json!("approved"), Some("ana"))
        );
        let refused = claiming.resume_options(&state.run_id, None).await.err().expect("refused");
        assert_eq!(
            support::audit_failure(&refused).expect("audit_failed").0.to_string(),
            "sink down"
        );
        let ready = c.desk.resume_options(&state.run_id, None).await.expect("read");
        assert!(matches!(ready, ResumeReadiness::Ready { .. }));
    });

    // A slow sink: no event is yielded before the sink accepted its entry.
    let accepted = Arc::new(Mutex::new(Vec::new()));
    let agent = scripted(
        vec![write_tool("send"), wipe()],
        vec![call_turn(&["send", "wipe"], "{}")],
        clock,
        "e-",
        vec![deny_wipe("R-hook")],
    );
    let mut run = audited_agent(agent, slow_sink(accepted.clone()))
        .run("Send it.", RunOptions::default())
        .expect("runs");
    let mut seen = 0;
    block_on(async {
        while let Some(event) = run.next().await {
            if matches!(
                event,
                AgentEvent::RunStarted { .. }
                    | AgentEvent::Decision { .. }
                    | AgentEvent::Interrupt { .. }
                    | AgentEvent::RunFinished { .. }
                    | AgentEvent::RunError { .. }
            ) {
                seen += 1;
            }
            assert_eq!(accepted.lock().expect("unpoisoned").len(), seen);
        }
    });
    assert_eq!(seen, 4);
}

/// FR-GOV16's session: a run that a hook denies once and that asks three requests, recorded,
/// refused, answered, claimed, released and resumed through audited wrappers, then an audited
/// store's delete and prune; canaries everywhere content may be.
fn full_session(content: AuditContent) -> Vec<AuditEntry> {
    let clock = MovableClock::new(1_000);
    let (mut audit, kept) = keeping(clock.clone());
    audit.actor = Some("u0".to_owned());
    audit.tenant = Some("A".to_owned());
    audit.content = content;
    let world = desk_world(clock.clone());
    let desk = audited_desk(world.desk, audit.clone());
    let tools = || {
        vec![write_tool("send"), write_tool("post"), wipe(), ask_tool(AskToolOptions::default())]
    };
    let form = json!({ "type": "object", "properties": { "answer": { "type": "string" } } });
    let input = json!({ "text": "CANARY-TOOL" }).to_string();
    let mut reply: Vec<Value> = ["send", "post", "wipe"]
        .iter()
        .map(|name| json!({ "type": "tool-call", "callId": format!("call-{name}"), "name": name, "input": input }))
        .collect();
    let ask = json!({ "message": "CANARY-ASK", "requestedSchema": form }).to_string();
    reply.push(json!({ "type": "tool-call", "callId": "call-ask", "name": "ask", "input": ask }));
    reply.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    let run = |script: Vec<Vec<ModelStreamPart>>, prefix: &str| {
        audited_agent(
            scripted(tools(), script, clock.clone(), prefix, vec![deny_wipe("CANARY-HOOK")]),
            audit.clone(),
        )
    };
    let mut options = RunOptions::default();
    options.durable = Some(desk.durable_run().expect("durable"));
    let first =
        run(vec![from_json(Value::Array(reply))], "a-").run("CANARY-INPUT", options).expect("runs");
    let asked_events = interrupts(&collect(first));
    let id = |name: &str| {
        let event = asked_events
            .iter()
            .find(|event| matches!(event, AgentEvent::Interrupt { request, .. } if request.call.as_ref().is_some_and(|call| call.name == name)))
            .expect("a request");
        asked(event).0
    };
    let run_id = asked(&asked_events[0]).1.run_id;
    block_on(async {
        desk.record(&asked_events, &record_options(&["u1"], DAY, "u1")).await.expect("recorded");
        desk.resume_options(&run_id, None).await.expect("read");
        let answers = [
            (
                "send",
                json!({ "actor": "u1", "answer": "approved", "input": { "text": "CANARY-EDIT" } }),
            ),
            ("post", json!({ "actor": "u1", "answer": "denied", "reason": "CANARY-REASON" })),
            (
                "ask",
                json!({ "actor": "u1", "answer": "approved", "content": { "answer": "CANARY-CONTENT" } }),
            ),
        ];
        for (name, input) in answers {
            desk.answer(&id(name), from_json(input)).await.expect("answered");
        }
        let ResumeReadiness::Ready { version, .. } =
            desk.resume_options(&run_id, None).await.expect("read")
        else {
            panic!("not ready")
        };
        desk.release(&run_id, version).await.expect("released");
        let ResumeReadiness::Ready { resume, approvals, durable, .. } =
            desk.resume_options(&run_id, None).await.expect("read")
        else {
            panic!("not ready again")
        };
        let mut options = RunOptions::default();
        options.durable = durable;
        let resumed: Vec<AgentEvent> = run(vec![text_turn("CANARY-OUTPUT")], "b-")
            .resume(&resume, approvals, options)
            .expect("resumes")
            .collect()
            .await;
        assert!(
            matches!(resumed.last(), Some(AgentEvent::RunFinished { output: Some(output), .. }) if *output == json!("CANARY-OUTPUT"))
        );
        let store = audited(
            conversations(clock.clone()) as Arc<dyn ManagedConversationStoreShape>,
            audit.clone(),
        );
        let unscoped = ScopeShape::default();
        store
            .append("c", exchange(&run_id, "CANARY-INPUT", "CANARY-OUTPUT"), &unscoped)
            .await
            .expect("appended");
        store.delete("c", &unscoped).await.expect("deleted");
        store.prune(&PruneQueryShape::new(2_000), &unscoped).await.expect("pruned");
    });
    entries(&kept)
}

/// FR-GOV16: given a scripted run and desk session giving every entry type, with canaries in the
/// input, tool inputs, an edited input, an elicitation and its answer, the reasons and the
/// output, when the entries are collected, then each is JSON-safe with strings, numbers and
/// booleans only, none holds a canary by default, and with content entry exactly the reasons
/// appear, in reason
#[test]
fn content_of_entries() {
    let quiet = full_session(AuditContent::None);
    let kinds: BTreeSet<&str> = quiet.iter().map(|entry| entry.kind.as_str()).collect();
    let all = [
        "run.started",
        "approval.applied",
        "hook.decision",
        "approval.raised",
        "run.ended",
        "approval.requested",
        "approval.answered",
        "run.claimed",
        "resume.refused",
        "run.released",
        "store.deleted",
        "store.pruned",
    ];
    assert_eq!(kinds, all.into_iter().collect());
    for entry in &quiet {
        let line = value(entry);
        let parsed: AuditEntry = from_json(line.clone());
        assert_eq!(value(&parsed), line);
        for field in line.as_object().expect("an object").values() {
            assert!(field.is_string() || field.is_number() || field.is_boolean(), "{field}");
        }
    }
    assert!(!serde_json::to_string(&quiet).expect("JSON").contains("CANARY"));

    let told = full_session(AuditContent::Entry);
    let mut reasons = BTreeSet::new();
    for entry in &told {
        let mut rest = entry.clone();
        rest.reason = None;
        assert!(!serde_json::to_string(&rest).expect("JSON").contains("CANARY"));
        if let Some(reason) = entry.reason.as_ref().filter(|reason| reason.starts_with("CANARY")) {
            reasons.insert(reason.clone());
        }
    }
    assert_eq!(reasons, ["CANARY-HOOK", "CANARY-REASON"].map(str::to_owned).into_iter().collect());
    assert!(told.iter().any(|entry| entry.reason.is_some()));
    let _: Option<&dyn Clock> = None;
    let _ = LugosError::config("unused");
}
