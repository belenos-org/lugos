// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The audit fixtures `conformance/fixtures/governance/audit/*.json` (ADR 0021, section 3),
//! replayed with this crate's wrappers over `lugos-hitl`'s memory stores and desk and
//! `lugos-testing`'s memory conversation store: each step's outcome and JSON lines equal the
//! reference's, field order included (`scripts/conformance/wave3/audit.ts` reads the vocabulary).

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, Approvals, BoxError, Budget, Clock, Decision, Effect, Middleware,
    ModelStreamPart, RunOptions, RunRecord, SerializedRunState, Tool, ToolContext, ToolOutput,
    ToolSpec, define_agent,
};
use lugos_governance::{
    AuditContent, AuditEntry, AuditOptions, ManagedConversationStoreShape, audited, audited_agent,
    audited_desk,
};
use lugos_hitl::{
    DeskOptions, LifecycleShape, ManagedApprovalStoreShape, ManagedRunStoreShape, PruneQueryShape,
    ResumeReadiness, ScopeShape, create_approvals, managed_memory_approval_store,
    managed_memory_run_store,
};
use lugos_testing::{canonical, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use support::{MovableClock, conversations, from_json};

/// A stub tool of a run setup: each call id gives a value.
struct StubTool {
    spec: ToolSpec,
    effect: Effect,
    approval: bool,
    calls: Value,
}

impl Tool for StubTool {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.approval)).boxed()
    }

    fn execute(
        &self,
        _input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let value = self.calls[&ctx.call_id]["value"].clone();
        future::ready(Ok(ToolOutput::Value(value))).boxed()
    }
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("a whole number")
}

/// The agent of `setup.agent` on the scripted model `setup.model.id` playing `turns`.
fn agent_of(setup: &Value, turns: &Value, prefix: &str) -> lugos_core::Agent {
    let agent = &setup["agent"];
    let tools = agent["tools"].as_array().expect("tools").iter().map(|tool| {
        let stub = StubTool {
            spec: from_json(json!({
                "name": tool["name"], "description": tool["description"],
                "inputSchema": tool["inputSchema"],
            })),
            effect: from_json(tool["effect"].clone()),
            approval: tool["needsApproval"] == json!(true),
            calls: tool["calls"].clone(),
        };
        Arc::new(stub) as Arc<dyn Tool>
    });
    let decisions = agent["decisions"].as_array().cloned().unwrap_or_default();
    let middleware = decisions.into_iter().map(|stub| {
        let name = stub["toolName"].as_str().expect("a tool name").to_owned();
        let decision: Decision = from_json(stub["decision"].clone());
        let mut middleware = Middleware::default();
        middleware.before_tool = Some(Arc::new(move |_, call| {
            let taken = if call.name == name { decision.clone() } else { Decision::Proceed };
            future::ready(Ok(taken)).boxed()
        }));
        middleware
    });
    let mut options = AgentOptions::default();
    options.name = agent["name"].as_str().expect("a name").to_owned();
    options.tools = tools.collect();
    options.middleware = middleware.collect();
    options.clock = Some(Arc::new(fixed_clock(
        number(&agent["clock"]["start"]),
        number(&agent["clock"]["step"]),
    )));
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    let turns: Vec<Vec<ModelStreamPart>> = from_json(turns.clone());
    let model = fake_model(turns).with_id(setup["model"]["id"].as_str().expect("an id"));
    define_agent(Arc::new(model), Budget::new(number(&agent["budget"]["maxSteps"])), options)
        .expect("a valid agent")
}

fn scope_of(tenant: &Value) -> ScopeShape {
    tenant.as_str().map_or_else(ScopeShape::default, ScopeShape::tenant)
}

/// Replays one fixture file, comparing each step's outcome and lines.
fn replay(name: &str) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../conformance/fixtures/governance/audit/{name}.json"));
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON");
    let setup = &fixture["setup"];
    let lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let held = Arc::clone(&lines);
    let audit = &setup["audit"];
    let clock = fixed_clock(number(&audit["clock"]["start"]), number(&audit["clock"]["step"]));
    let mut options = AuditOptions::new(
        move |entry: AuditEntry| {
            held.lock().expect("unpoisoned").push(serde_json::to_string(&entry).expect("JSON"));
            future::ready(Ok(())).boxed()
        },
        Arc::new(clock),
    );
    options.actor = audit["actor"].as_str().map(str::to_owned);
    options.tenant = audit["tenant"].as_str().map(str::to_owned);
    if audit["content"] == "entry" {
        options.content = AuditContent::Entry;
    }
    let desk = setup["desk"].as_object().map(|desk| {
        let clock: Arc<dyn Clock> =
            Arc::new(fixed_clock(number(&desk["clock"]["start"]), number(&desk["clock"]["step"])));
        let store = Arc::new(managed_memory_approval_store(Arc::clone(&clock)));
        let desk = create_approvals(DeskOptions::new(store, clock)).expect("a desk");
        audited_desk(Arc::new(desk), options.clone())
    });
    let store_clock = MovableClock::new(0);
    let runs = audited(
        Arc::new(managed_memory_run_store(store_clock.clone())) as Arc<dyn ManagedRunStoreShape>,
        options.clone(),
    );
    let approvals = audited(
        Arc::new(managed_memory_approval_store(store_clock.clone()))
            as Arc<dyn ManagedApprovalStoreShape>,
        options.clone(),
    );
    let talks = audited(
        conversations(store_clock.clone()) as Arc<dyn ManagedConversationStoreShape>,
        options.clone(),
    );
    let lifecycle = |store: &Value| -> &dyn LifecycleShape {
        match store.as_str() {
            Some("run") => &runs,
            Some("approval") => &approvals,
            _ => &talks,
        }
    };
    block_on(async {
        for seed in setup["stores"]["seeds"].as_array().cloned().unwrap_or_default() {
            store_clock.set(number(&seed["at"]));
            let scope = scope_of(&seed["tenant"]);
            if let Some(run) = seed.get("run") {
                let record: RunRecord = from_json(run.clone());
                runs.create(record, &scope).await.expect("created");
            } else if let Some(save) = seed.get("saveRun") {
                let state: SerializedRunState = from_json(save["state"].clone());
                let run_id = save["runId"].as_str().expect("a run id");
                approvals.save_run(run_id, state, &scope).await.expect("saved");
            } else {
                let append = &seed["append"];
                let id = append["conversationId"].as_str().expect("an id");
                let exchange = from_json(append["exchange"].clone());
                ManagedConversationStoreShape::append(&talks, id, exchange, &scope)
                    .await
                    .expect("appended");
            }
        }
        assert_eq!(*lines.lock().expect("unpoisoned"), Vec::<String>::new(), "{name}: seeds");

        let mut events: Vec<AgentEvent> = Vec::new();
        let mut ready: Option<(SerializedRunState, Approvals)> = None;
        for (index, step) in fixture["steps"].as_array().expect("steps").iter().enumerate() {
            lines.lock().expect("unpoisoned").clear();
            let act = &step["do"];
            let outcome = match act["op"].as_str().expect("an op") {
                op @ ("run" | "resume") => {
                    let prefix = act["ids"]["prefix"].as_str().expect("a prefix");
                    let agent =
                        audited_agent(agent_of(setup, &act["turns"], prefix), options.clone());
                    let handle = if op == "run" {
                        agent.run(act["input"].as_str().expect("an input"), RunOptions::default())
                    } else {
                        let (state, answers) = ready.clone().expect("a ready resume");
                        agent.resume(&state, answers, RunOptions::default())
                    };
                    events = handle.expect("the run starts").collect().await;
                    match events.last() {
                        Some(AgentEvent::RunFinished { stop_reason, .. }) => {
                            json!({ "stopReason": stop_reason })
                        }
                        Some(AgentEvent::RunError { error }) => json!({ "error": error.code }),
                        _ => json!({ "error": null }),
                    }
                }
                "record" => {
                    let record = from_json(act["options"].clone());
                    let desk = desk.as_ref().expect("a desk");
                    let writes = desk.record(&events, &record).await.expect("recorded");
                    let kinds = writes.iter().map(|write| match write {
                        lugos_core::ApprovalWrite::Ok(_) => "ok",
                        lugos_core::ApprovalWrite::Conflict(_) => "conflict",
                    });
                    json!(kinds.collect::<Vec<_>>())
                }
                "answer" => {
                    let desk = desk.as_ref().expect("a desk");
                    let request_id = act["requestId"].as_str().expect("a request id");
                    let answered = desk.answer(request_id, from_json(act["input"].clone())).await;
                    let kind = serde_json::to_value(answered.expect("answered")).expect("JSON");
                    json!({ "kind": kind["kind"] })
                }
                "resumeOptions" => {
                    let desk = desk.as_ref().expect("a desk");
                    let run_id = act["runId"].as_str().expect("a run id");
                    match desk.resume_options(run_id, None).await.expect("read") {
                        ResumeReadiness::Ready { resume, approvals, .. } => {
                            ready = Some((resume, approvals));
                            json!({ "ready": true })
                        }
                        ResumeReadiness::Pending { pending } => {
                            json!({ "pending": pending.len(), "ready": false })
                        }
                        ResumeReadiness::Missing => json!({ "ready": false, "reason": "missing" }),
                        _ => json!({ "ready": false }),
                    }
                }
                "delete" => {
                    let id = act["id"].as_str().expect("an id");
                    let store = lifecycle(&act["store"]);
                    let deleted =
                        store.delete(id, &scope_of(&act["tenant"])).await.expect("deleted");
                    let kind = if deleted == lugos_hitl::Deleted::Ok { "ok" } else { "missing" };
                    json!({ "kind": kind })
                }
                _ => {
                    let query = PruneQueryShape::new(number(&act["before"]));
                    let store = lifecycle(&act["store"]);
                    let deleted = store.prune(&query, &scope_of(&act["tenant"])).await;
                    json!({ "deleted": deleted.expect("pruned") })
                }
            };
            let what = format!("{name}, step {index} ({})", act["op"]);
            let mut expected_outcome = step["outcome"].as_str().expect("an outcome").to_owned();
            let mut expected: Vec<String> = from_json(step["lines"].clone());
            if name == "scripted-run" && index == 1 {
                // Divergence D-39: the scripted error part is JSON, read with its code.
                expected_outcome = r#"{"error":"rate_limited"}"#.to_owned();
                let ended = expected.last_mut().expect("a run.ended line");
                *ended = ended.replace(
                    r#""outcome":"error"}"#,
                    r#""outcome":"error","code":"rate_limited"}"#,
                );
            }
            assert_eq!(canonical(&outcome), expected_outcome, "{what}");
            assert_eq!(*lines.lock().expect("unpoisoned"), expected, "{what}");
        }
    });
}

/// FR-PRT11: given the audit fixtures of a scripted run, a desk resume, a refused resume, a
/// deletion, a prune and an unsorted case, when each is replayed with the audited agent, desk and
/// stores, then every step's outcome and every JSON line equal the reference's, field order
/// included
#[test]
fn audit_fixtures_replay_exactly() {
    for name in ["scripted-run", "desk-resume", "refused-resume", "deletion", "prune", "unsorted"] {
        replay(name);
    }
}
