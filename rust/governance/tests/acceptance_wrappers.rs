// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/wrappers.test.ts
//!
//! The edges of the audit wrappers and `forget` (ADR 0017, sections 4 and 6): the pure entry
//! fold, a consumer that stops early or reads only `result`, pass-through methods, non-durable
//! desks, sinks that fail with a bare string, and `forget` over more than one page. A Rust
//! consumer that stops early aborts through its signal before reading the result (divergence
//! D-38), and a second iteration cannot be written (D-5). The audited desk always has
//! `durable_run`, which fails over a non-durable desk (D-40).

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, AgentOptions, ApprovalRecord, ApprovalStatus, ApprovalUpdate,
    ApprovalWrite, BoxError, Budget, Decision, Lease, Middleware, ModelStreamPart, RecordLease,
    RunOptions, RunWrite, SerializedRunState, Tool, define_agent,
};
use lugos_governance::{
    AuditContent, AuditEntry, AuditOptions, ForgetStores, ManagedConversationStoreShape, audited,
    audited_agent, audited_desk, forget,
};
use lugos_hitl::{
    AskToolOptions, LifecycleShape, ListQueryShape, ManagedApprovalStoreShape,
    ManagedRunStoreShape, RecordOptions, ResumeReadiness, ScopeShape, ask_tool,
};
use lugos_testing::{fake_model, sequential_ids};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use support::{
    DAY, MovableClock, asked, call_turn, clear, collect, conversations, entries, exchange, fixed,
    from_json, interrupts, keeping, scripted, text_turn, value, write_tool,
};

fn approvals_state(run_id: &str) -> SerializedRunState {
    from_json(json!({
        "version": 1, "runId": run_id, "agent": "assistant", "messages": [], "step": 1,
        "usage": { "inputTokens": 0, "outputTokens": 0 }, "pendingToolCalls": [], "toolResults": [],
        "approvals": [
            {
                "requestId": "q1", "reason": "send needs approval",
                "call": { "callId": "c1", "name": "send", "input": "{}" }, "effect": "write",
            },
            { "requestId": "q2", "reason": "ask needs an answer" },
        ],
    }))
}

fn ask_turn() -> Vec<ModelStreamPart> {
    let input = json!({
        "message": "Which?",
        "requestedSchema": { "type": "object", "properties": { "pick": { "type": "string" } } },
    });
    from_json(json!([
        { "type": "tool-call", "callId": "call-ask", "name": "ask", "input": input.to_string() },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
}

fn asking_agent(
    script: Vec<Vec<ModelStreamPart>>,
    prefix: &str,
    middleware: Vec<Middleware>,
) -> lugos_core::Agent {
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = vec![ask_tool(AskToolOptions::default()) as Arc<dyn Tool>];
    options.middleware = middleware;
    options.clock = Some(fixed(0));
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    define_agent(Arc::new(fake_model(script)), Budget::new(4), options).expect("a valid agent")
}

/// given a hook that guides once and a run resumed with a declined elicitation, a reason and an
/// answer key naming no request, when they are audited with content, then guide keeps its
/// feedback as the reason, the declined request is denied with code decline and its reason, and
/// the extra key gives nothing
#[test]
fn entry_fold() {
    let (mut audit, kept) = keeping(fixed(0));
    audit.content = AuditContent::Entry;
    let guided = Arc::new(AtomicBool::new(false));
    let mut middleware = Middleware::default();
    middleware.after_model = Some(Arc::new(move |_, _| {
        let decision = if guided.swap(true, Ordering::SeqCst) {
            Decision::Proceed
        } else {
            Decision::Guide { feedback: "shorter".to_owned() }
        };
        future::ready(Ok(decision)).boxed()
    }));
    let agent = audited_agent(
        asking_agent(vec![ask_turn(), ask_turn()], "g-", vec![middleware]),
        audit.clone(),
    );
    let events = collect(agent.run("Ask me.", RunOptions::default()).expect("runs"));
    let (request_id, state) = asked(&interrupts(&events)[0]);
    let decision =
        entries(&kept).into_iter().find(|entry| entry.kind == "hook.decision").expect("a decision");
    let hook = value(&decision);
    assert_eq!(
        (&hook["hook"], &hook["outcome"], &hook["reason"]),
        (&json!("afterModel"), &json!("guide"), &json!("shorter"))
    );

    clear(&kept);
    let resumed = audited_agent(asking_agent(vec![text_turn("Fine.")], "h-", vec![]), audit);
    let approvals = from_json(json!({
        request_id.clone(): { "answer": "denied", "action": "decline", "reason": "not now" },
        "other": { "answer": "approved" },
    }));
    block_on(resumed.resume(&state, approvals, RunOptions::default()).expect("resumes").result());
    let applied: Vec<Value> =
        entries(&kept).iter().filter(|entry| entry.kind == "approval.applied").map(value).collect();
    assert_eq!(
        applied,
        vec![json!({
            "type": "approval.applied", "at": 0, "runId": state.run_id, "agent": "assistant",
            "requestId": request_id, "callId": "call-ask", "toolName": "ask", "effect": "read",
            "outcome": "denied", "code": "decline", "reason": "not now",
        })]
    );
}

/// given an audited run, when its consumer breaks out early, then the inner run is aborted and
/// every remaining event is still audited; a second iteration throws run_consumed
#[test]
fn break_out_early() {
    let (audit, kept) = keeping(fixed(0));
    let agent = audited_agent(
        scripted(vec![write_tool("send")], vec![text_turn("Hello.")], fixed(0), "a-", vec![]),
        audit,
    );
    let controller = AbortController::new();
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut handle = agent.run("Hi.", options).expect("runs");
    let result = block_on(async {
        while let Some(event) = handle.next().await {
            if matches!(event, AgentEvent::RunStarted { .. }) {
                break;
            }
        }
        // A Rust consumer that stops aborts through its signal and reads the result: dropping the
        // handle would drop the run (divergence D-38).
        controller.abort();
        handle.result().await
    });
    let kinds: Vec<(String, Option<String>)> =
        entries(&kept).into_iter().map(|entry| (entry.kind, entry.outcome)).collect();
    assert_eq!(
        kinds,
        [("run.started".to_owned(), None), ("run.ended".to_owned(), Some("aborted".to_owned()))]
    );
    assert_eq!(json!(result.stop_reason), json!("aborted"));
}

/// given an audited run whose consumer reads only result, or reads result after breaking, when
/// it ends, then the result is the inner result and every entry is written
#[test]
fn read_only_result() {
    let (audit, kept) = keeping(fixed(0));
    let agent = audited_agent(
        scripted(vec![], vec![text_turn("Hello.")], fixed(0), "b-", vec![]),
        audit.clone(),
    );
    let result = block_on(agent.run("Hi.", RunOptions::default()).expect("runs").result());
    assert_eq!(result.output, Some(json!("Hello.")));
    let kinds: Vec<String> = entries(&kept).into_iter().map(|entry| entry.kind).collect();
    assert_eq!(kinds, ["run.started", "run.ended"]);

    let again =
        audited_agent(scripted(vec![], vec![text_turn("Again.")], fixed(0), "b2-", vec![]), audit);
    let mut read = again.run("Again.", RunOptions::default()).expect("runs");
    let result = block_on(async {
        read.next().await;
        read.result().await
    });
    assert_eq!(json!(result.stop_reason), json!("end"));
}

/// given a sink that throws a string, when a run is audited, then the run ends with run.error
/// audit_failed naming it
#[test]
fn sink_fails_with_a_string() {
    let sink = |_: AuditEntry| -> BoxFuture<'static, Result<(), BoxError>> {
        future::ready(Err(BoxError::from("disk full"))).boxed()
    };
    let agent = audited_agent(
        scripted(vec![], vec![text_turn("Hello.")], fixed(0), "c-", vec![]),
        AuditOptions::new(sink, fixed(0)),
    );
    let result = block_on(agent.run("Hi.", RunOptions::default()).expect("runs").result());
    let error = result.error.expect("an error");
    assert_eq!(error.code.as_deref(), Some("audit_failed"));
    assert!(error.message.contains("disk full"), "{}", error.message);
    assert_eq!(result.output, None);
}

/// given an audited non-durable desk, when a run is recorded, read, queued and released, then
/// get, queue and runAgent pass through unaudited, release gives run.released, and the desk is
/// not durable
#[test]
fn desk_pass_through() {
    let clock = MovableClock::new(1_000);
    let (mut audit, kept) = keeping(clock.clone());
    audit.tenant = Some("A".to_owned());
    let store = Arc::new(lugos_hitl::managed_memory_approval_store(clock.clone()));
    let plain = lugos_hitl::create_approvals(lugos_hitl::DeskOptions::new(store, clock.clone()))
        .expect("a desk");
    let desk = audited_desk(Arc::new(plain), audit);
    assert!(desk.durable_run().is_err());
    let agent =
        scripted(vec![write_tool("send")], vec![call_turn(&["send"], "{}")], clock, "d-", vec![]);
    let asked_events =
        interrupts(&collect(agent.run("Send.", RunOptions::default()).expect("runs")));
    let (request_id, state) = asked(&asked_events[0]);
    block_on(async {
        desk.record(&asked_events, &RecordOptions::new(["ana"], DAY)).await.expect("recorded");
        clear(&kept);
        let record = desk.get(&request_id).await.expect("read").expect("a record");
        assert_eq!(record.status, ApprovalStatus::Pending);
        assert_eq!(desk.queue("ana").await.expect("read").len(), 1);
        assert_eq!(
            desk.run_agent(&state.run_id).await.expect("read").as_deref(),
            Some("assistant")
        );
        assert!(entries(&kept).is_empty());
        desk.answer(&request_id, from_json(json!({ "actor": "ana", "answer": "approved" })))
            .await
            .expect("answered");
        let ResumeReadiness::Ready { version, .. } =
            desk.resume_options(&state.run_id, None).await.expect("read")
        else {
            panic!("not ready")
        };
        desk.release(&state.run_id, version).await.expect("released");
    });
    let kinds: Vec<(String, Option<String>)> =
        entries(&kept).into_iter().map(|entry| (entry.kind, entry.tenant)).collect();
    let a = Some("A".to_owned());
    assert_eq!(
        kinds,
        [
            ("approval.answered".to_owned(), a.clone()),
            ("run.claimed".to_owned(), a.clone()),
            ("run.released".to_owned(), a),
        ]
    );
}

fn record(fields: Value) -> ApprovalRecord {
    let mut base = json!({
        "requestId": "q1", "runId": "r1", "assignees": ["ana"], "createdAt": 0,
        "expiresAt": DAY, "status": "pending", "version": 0,
    });
    base.as_object_mut().expect("an object").extend(fields.as_object().expect("an object").clone());
    from_json(base)
}

/// given audited managed stores, when every method other than delete and prune is called, then
/// each returns what the store returns and gives no entry
#[test]
fn store_pass_through() {
    let (audit, kept) = keeping(fixed(0));
    let unscoped = ScopeShape::default();
    let runs = audited(
        Arc::new(lugos_hitl::managed_memory_run_store(fixed(0))) as Arc<dyn ManagedRunStoreShape>,
        audit.clone(),
    );
    let approvals = audited(
        Arc::new(lugos_hitl::managed_memory_approval_store(fixed(0)))
            as Arc<dyn ManagedApprovalStoreShape>,
        audit.clone(),
    );
    let talks = audited(conversations(fixed(0)) as Arc<dyn ManagedConversationStoreShape>, audit);
    block_on(async {
        let mut created: lugos_core::RunRecord = support::ended("r1", "assistant");
        created.state = approvals_state("r1");
        created.status = lugos_core::RunStatus::Interrupted;
        runs.create(created, &unscoped).await.expect("created");
        let lease = RecordLease { owner: "o".to_owned(), expires_at: 100 };
        let acquired = runs.acquire("r1", 0, lease, 0, &unscoped).await.expect("acquired");
        assert!(matches!(acquired, lugos_core::Acquired::Ok(_)));
        let mut update = RunWrite::default();
        update.expires_at = None;
        let lease = Lease { owner: "o".to_owned(), version: 1, expires_at: 100 };
        let written = runs.write("r1", lease, update, &unscoped).await.expect("written");
        assert_eq!(written, lugos_core::Written::Ok);
        approvals.save_run("r1", approvals_state("r1"), &unscoped).await.expect("saved");
        let version =
            approvals.load_run("r1", &unscoped).await.expect("read").expect("a run").version;
        let claimed = approvals.claim_run("r1", version, &unscoped).await.expect("claimed");
        assert!(matches!(claimed, lugos_core::RunClaim::Ok(_)));
        let put = approvals.put(record(json!({})), &unscoped).await.expect("put");
        assert!(matches!(put, ApprovalWrite::Ok(_)));
        let got = approvals.get("q1", &unscoped).await.expect("read").expect("a record");
        assert_eq!(got.status, ApprovalStatus::Pending);
        let mut answer = ApprovalUpdate::new(ApprovalStatus::Approved);
        answer.answered_by = Some("ana".to_owned());
        let answered = approvals.answer("q1", 0, answer, &unscoped).await.expect("answered");
        assert!(matches!(answered, Some(ApprovalWrite::Ok(_))));
        assert_eq!(approvals.for_run("r1", &unscoped).await.expect("read").len(), 1);
        assert!(approvals.pending_for(None, &unscoped).await.expect("read").is_empty());
        let page = approvals.list(&ListQueryShape::new(5), &unscoped).await.expect("listed");
        let ids: Vec<String> = page.items.into_iter().map(|item| item.id).collect();
        assert_eq!(ids, ["r1"]);
        talks.append("c1", exchange("r1", "Hi", "Hello"), &unscoped).await.expect("appended");
        assert_eq!(talks.load("c1", 1, &unscoped).await.expect("loaded").len(), 1);
    });
    assert!(entries(&kept).is_empty());
}

/// given more than one page of records of a subject in one store and no other store, when
/// forget runs, then it pages through every record and deletes them all
#[test]
fn forget_pages() {
    let runs: Arc<dyn ManagedRunStoreShape> =
        Arc::new(lugos_hitl::managed_memory_run_store(fixed(0)));
    let labels = BTreeMap::from([("subject".to_owned(), "u1".to_owned())]);
    let mut scope = ScopeShape::default();
    scope.labels = labels.clone();
    let view = lugos_governance::scoped(Arc::clone(&runs), scope);
    block_on(async {
        for index in 0..1_002 {
            let run_id = format!("r{index}");
            lugos_core::RunStore::create(&view, support::ended(&run_id, "assistant"))
                .await
                .expect("created");
        }
        let mut stores = ForgetStores::default();
        stores.runs = Some(Arc::new(Lifecycle(Arc::clone(&runs))));
        let forgotten = forget(&stores, &labels, &ScopeShape::default()).await.expect("forgot");
        assert_eq!(forgotten.runs.len(), 1_002);
        assert!(forgotten.approvals.is_empty());
        let left =
            runs.list(&ListQueryShape::new(10), &ScopeShape::default()).await.expect("listed");
        assert!(left.items.is_empty());
    });
}

/// A run store as the lifecycle `forget` takes.
struct Lifecycle(Arc<dyn ManagedRunStoreShape>);

impl LifecycleShape for Lifecycle {
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<lugos_hitl::Deleted, BoxError>> {
        self.0.delete(id, scope)
    }

    fn prune<'a>(
        &'a self,
        query: &'a lugos_hitl::PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>> {
        self.0.prune(query, scope)
    }

    fn list<'a>(
        &'a self,
        query: &'a ListQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<lugos_hitl::Page, BoxError>> {
        self.0.list(query, scope)
    }
}
