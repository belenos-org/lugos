// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/approval-effect.test.ts
//!
//! Approval requests carry the tool's effect, and records keep the request's own reason (ADR
//! 0006, section 9): FR-H8, through real agent runs, the reference memory store and the shared
//! contract.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentEvent, AgentOptions, ApprovalRequest, BoxError, Budget, Decision, Effect, Middleware,
    ModelStreamPart, RunOptions, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_hitl::{RecordOptions, memory_approval_store};
use lugos_testing::{approval_store_contract, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::planted::{Plant, Planted, failed};
use support::{desk, from_json, requests, text_turn, tool_turn};

struct Named {
    name: &'static str,
    effect: Effect,
    needs_approval: bool,
}

impl Tool for Named {
    fn spec(&self) -> ToolSpec {
        from_json(json!({
            "name": self.name, "description": format!("Runs {}.", self.name),
            "inputSchema": { "type": "object" },
        }))
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.needs_approval)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(json!(format!("{} done", self.name))))).boxed()
    }
}

fn tool(name: &'static str, effect: Effect, needs_approval: bool) -> Arc<dyn Tool> {
    Arc::new(Named { name, effect, needs_approval })
}

fn interrupting(reason: &'static str) -> future::BoxFuture<'static, Result<Decision, BoxError>> {
    future::ready(Ok(Decision::Interrupt { reason: reason.to_owned() })).boxed()
}

/// The events and first request of a run of a fresh agent with ids `<prefix>N`.
fn interrupt_of(
    prefix: &str,
    tools: Vec<Arc<dyn Tool>>,
    turn: Vec<ModelStreamPart>,
    middleware: Middleware,
) -> (Vec<AgentEvent>, ApprovalRequest) {
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = tools;
    options.middleware = vec![middleware];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    let agent = define_agent(Arc::new(fake_model(vec![turn])), Budget::new(4), options)
        .expect("a valid agent");
    let events = support::collect(agent.run("Do it.", RunOptions::default()));
    let request = requests(&events).into_iter().next().expect("the run was interrupted");
    (events, request)
}

/// FR-H8: given a tool with effect write that needs approval, a beforeTool interrupt with a reason
/// on a call to a read tool, and a beforeModel interrupt with a reason, when the runs interrupt
/// and record stores them, then the requests have effect write, read and none, each record has
/// that effect and requestReason equal to the request's reason, and approvalStoreContract passes
/// on memoryApprovalStore and fails on a planted store that drops either field
#[test]
fn requests_carry_the_effect_and_records_keep_the_reason() {
    let write = interrupt_of(
        "write-",
        vec![tool("save_note", Effect::Write, true)],
        tool_turn(&["save_note"]),
        Middleware::default(),
    );
    let mut before_tool = Middleware::default();
    before_tool.before_tool = Some(Arc::new(|_, _| interrupting("Check the lookup first.")));
    let read = interrupt_of(
        "read-",
        vec![tool("lookup", Effect::Read, false)],
        tool_turn(&["lookup"]),
        before_tool,
    );
    let mut before_model = Middleware::default();
    before_model.before_model = Some(Arc::new(|_| interrupting("Confirm before answering.")));
    let model = interrupt_of("model-", Vec::new(), text_turn("Hello."), before_model);
    assert_eq!(
        (write.1.reason.as_str(), write.1.effect),
        ("save_note needs approval", Some(Effect::Write))
    );
    assert_eq!(
        (read.1.reason.as_str(), read.1.effect),
        ("Check the lookup first.", Some(Effect::Read))
    );
    assert_eq!((model.1.reason.as_str(), model.1.effect), ("Confirm before answering.", None));
    assert!(json!(model.1).get("effect").is_none());

    let store = Arc::new(memory_approval_store());
    let approvals = desk(store.clone(), Arc::new(fixed_clock(1_000, 0)));
    for ((events, request), effect) in
        [(write, Some(Effect::Write)), (read, Some(Effect::Read)), (model, None)]
    {
        block_on(approvals.record(&events, &RecordOptions::new(["ana"], 60_000)))
            .expect("recorded");
        let record = block_on(lugos_core::ApprovalStore::get(&*store, &request.request_id))
            .expect("read")
            .expect("stored");
        assert_eq!(record.effect, effect);
        assert_eq!(json!(record).get("effect").is_some(), effect.is_some());
        assert_eq!(record.request_reason.as_deref(), Some(request.reason.as_str()));
    }

    let cases = approval_store_contract(memory_approval_store);
    assert_eq!(failed(&cases), Vec::<String>::new());
    let kept: Vec<String> = cases
        .iter()
        .map(|case| case.name.clone())
        .filter(|name| name.starts_with("put: keeps the effect and the requestReason"))
        .collect();
    assert_eq!(kept.len(), 1);
    for plant in [Plant::DropsEffect, Plant::DropsRequestReason] {
        let planted = failed(&approval_store_contract(move || Planted::new(plant)));
        assert!(kept.iter().all(|name| planted.contains(name)), "{plant:?}: {planted:?}");
    }
}
