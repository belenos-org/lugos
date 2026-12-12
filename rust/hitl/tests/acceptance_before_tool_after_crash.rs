// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! What a `before_tool` hook decides about a tool call at recovery (ADR 0008, section 5, amended
//! on 12 December 2026): it is asked again, and its answer may have changed, for example a quota.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalRecord, ApprovalStore, BoxError, Budget,
    CheckpointPoint, Clock, Decision, Effect, IdGen, Middleware, ModelStreamPart, RunOptions, Save,
    Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_hitl::{
    ApprovalDesk, DeskOptions, DurableRuns, MemoryApprovalStore, RecordOptions, ResumeReadiness,
    create_approvals, memory_approval_store, memory_run_store,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::durable::Dying;
use support::{
    MovableClock, answer, collect, from_json, interrupts, readiness_json, results, text_turn,
};

/// What the hook answers: a decision, or an error.
type Decide = fn() -> Result<Decision, BoxError>;

fn proceed() -> Result<Decision, BoxError> {
    Ok(Decision::Proceed)
}
fn deny() -> Result<Decision, BoxError> {
    Ok(Decision::Deny { reason: "quota".to_owned() })
}
fn guide() -> Result<Decision, BoxError> {
    Ok(Decision::Guide { feedback: "quota".to_owned() })
}
fn ask() -> Result<Decision, BoxError> {
    Ok(Decision::Interrupt { reason: "quota".to_owned() })
}
fn fails() -> Result<Decision, BoxError> {
    Err("no quota service".into())
}

fn unknown() -> Value {
    json!({ "code": "tool_outcome_unknown", "message": "quota" })
}
fn denied() -> Value {
    json!({ "code": "denied", "message": "quota" })
}

/// The save after which the first process dies.
#[derive(Clone, Copy, PartialEq)]
enum Dies {
    Reply,
    Begin,
    Settle,
}

/// A tool that records its inputs, shared by the processes.
struct Pay {
    idempotent: bool,
    ran: Arc<Mutex<Vec<Value>>>,
}

impl Tool for Pay {
    fn spec(&self) -> ToolSpec {
        from_json(
            json!({ "name": "pay", "description": "Pays.", "inputSchema": { "type": "object" } }),
        )
    }

    fn effect(&self) -> Effect {
        Effect::External
    }

    fn idempotent(&self) -> bool {
        self.idempotent
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.ran.lock().expect("unpoisoned").push(input);
        future::ready(Ok(ToolOutput::Value(json!("paid")))).boxed()
    }
}

/// A run whose first process died right after its first save at a point; each later process
/// recovers or resumes it, with a hook that now answers `decide`.
struct Recovery {
    decide: Decide,
    idempotent: bool,
    clock: Arc<MovableClock>,
    store: Arc<MemoryApprovalStore>,
    desk: ApprovalDesk,
    ids: Arc<dyn IdGen>,
    ran: Arc<Mutex<Vec<Value>>>,
}

impl Recovery {
    fn new(dies: Dies, decide: Decide, idempotent: bool) -> Self {
        let clock = MovableClock::new(1_000);
        let store = Arc::new(memory_approval_store());
        let mut options = DeskOptions::new(store.clone(), clock.clone());
        options.runs = Some(DurableRuns {
            store: Arc::new(memory_run_store()),
            ids: Arc::new(sequential_ids("lease-")),
            lease_ms: 1_000,
        });
        let run = Self {
            decide,
            idempotent,
            clock,
            store,
            desk: create_approvals(options).expect("a valid desk"),
            ids: Arc::new(sequential_ids("id-")),
            ran: Arc::default(),
        };
        let call = from_json(json!([
            { "type": "tool-call", "callId": "c1", "name": "pay", "input": "{\"n\":1}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ]));
        let port = run.desk.durable_run().expect("a desk with runs");
        let mut options = RunOptions::default();
        options.durable = Some(Dying::new(port, move |save| match save {
            Save::Checkpoint { point, .. } => {
                dies == Dies::Reply && *point == CheckpointPoint::Reply
            }
            Save::Begin { .. } => dies == Dies::Begin,
            Save::Settle { .. } => dies == Dies::Settle,
            _ => false,
        }));
        collect(run.agent(proceed, vec![call, text_turn("ok")]).run("go", options));
        run
    }

    fn agent(&self, decide: Decide, turns: Vec<Vec<ModelStreamPart>>) -> Agent {
        let mut hook = Middleware::default();
        hook.before_tool = Some(Arc::new(move |_, _| future::ready(decide()).boxed()));
        let mut options = AgentOptions::default();
        options.name = "a".to_owned();
        options.middleware = vec![hook];
        options.tools =
            vec![Arc::new(Pay { idempotent: self.idempotent, ran: Arc::clone(&self.ran) })];
        options.clock = Some(Arc::new(fixed_clock(0, 0)));
        options.ids = Some(Arc::clone(&self.ids));
        define_agent(Arc::new(fake_model(turns)), Budget::new(4), options).expect("a valid agent")
    }

    /// Runs one more process to its end: what the model reads of the call, and the run's error.
    fn process(&self) -> (Vec<Value>, Vec<String>) {
        self.clock.set(self.clock.now() + 2_000);
        let ready = block_on(self.desk.resume_options("id-1", None)).expect("read");
        let shown = readiness_json(&ready);
        let ResumeReadiness::Ready { resume, approvals, durable, .. } = ready else {
            panic!("not ready: {shown}")
        };
        let mut options = RunOptions::default();
        options.durable = durable;
        let agent = self.agent(self.decide, vec![text_turn("ok")]);
        let events = collect(agent.resume(&resume, approvals, options));
        let asked = interrupts(&events);
        if !asked.is_empty() {
            let recording = RecordOptions::new(["u"], 1_000_000_000);
            block_on(self.desk.record(&asked, &recording)).expect("recorded");
        }
        let errors = events.iter().filter_map(|event| match event {
            AgentEvent::RunError { error } => Some(error.message.clone()),
            _ => None,
        });
        (results(&events).into_iter().map(|result| result.output).collect(), errors.collect())
    }

    fn questions(&self) -> Vec<ApprovalRecord> {
        block_on(self.store.pending_for(Some("u"))).expect("read")
    }

    /// Answers the pending request, and gives the outcome's kind.
    fn answer(&self, given: Value) -> Value {
        let id = self.questions().remove(0).request_id;
        let outcome = block_on(self.desk.answer(&id, answer("u", given))).expect("answered");
        serde_json::to_value(outcome).expect("JSON")["kind"].clone()
    }

    fn ran(&self) -> Vec<Value> {
        self.ran.lock().expect("unpoisoned").clone()
    }
}

/// given a call that had begun, idempotent or not, when the hook denies it or answers in its
/// place, then the model reads `tool_outcome_unknown` with its words and the call does not run
#[test]
fn a_refusal_of_a_begun_call() {
    for idempotent in [false, true] {
        for decide in [deny as Decide, guide] {
            let run = Recovery::new(Dies::Begin, decide, idempotent);
            assert_eq!(run.process(), (vec![unknown()], vec![]), "{:?}", decide());
            assert!(run.ran().is_empty());
        }
    }
}

/// given a call that had begun, idempotent or not, when the hook interrupts, then its question
/// carries `outcome_unknown` and takes no edited input, a denial gives `tool_outcome_unknown` and
/// an approval runs the call once with its input
#[test]
fn a_question_about_a_begun_call() {
    for idempotent in [false, true] {
        let run = Recovery::new(Dies::Begin, ask, idempotent);
        assert_eq!(run.process(), (vec![], vec![]));
        let asked = serde_json::to_value(run.questions().remove(0)).expect("JSON");
        assert_eq!(asked["outcomeUnknown"], json!({ "key": "id-1:1:0" }));
        assert_eq!((&asked["requestReason"], &asked["input"]), (&json!("quota"), &json!({"n": 1})));
        let edited = json!({ "answer": "approved", "input": { "n": 2 } });
        assert_eq!(run.answer(edited), "invalid");
        assert_eq!(run.answer(json!({ "answer": "denied", "reason": "quota" })), "ok");
        assert_eq!(run.process(), (vec![unknown()], vec![]));
        assert!(run.ran().is_empty());

        let run = Recovery::new(Dies::Begin, ask, idempotent);
        run.process();
        assert_eq!(run.answer(json!({ "answer": "approved" })), "ok");
        assert_eq!(run.process(), (vec![json!("paid")], vec![]));
        assert_eq!(run.ran(), [json!({ "n": 1 })]);
    }
}

/// given a call whose outcome was saved, when the hook denies it, answers in its place or
/// interrupts, then the saved outcome is used, with no question and no second run
#[test]
fn a_saved_outcome_stands() {
    for decide in [deny as Decide, guide, ask] {
        let run = Recovery::new(Dies::Settle, decide, false);
        assert_eq!(run.process(), (vec![json!("paid")], vec![]), "{:?}", decide());
        assert!(run.questions().is_empty());
        assert_eq!(run.ran(), [json!({ "n": 1 })]);
    }
}

/// given a call that had not begun, when the hook denies it or a human denies its question, then
/// the model reads `denied`, as with no crash
#[test]
fn a_call_that_had_not_begun() {
    let run = Recovery::new(Dies::Reply, deny, false);
    assert_eq!(run.process(), (vec![denied()], vec![]));
    let run = Recovery::new(Dies::Reply, ask, false);
    run.process();
    assert!(run.questions()[0].outcome_unknown.is_none());
    run.answer(json!({ "answer": "denied", "reason": "quota" }));
    assert_eq!(run.process(), (vec![denied()], vec![]));
}

/// given a call that had begun, when the hook fails, then the run ends with its error: the call
/// does not run and the model reads nothing about it
#[test]
fn a_hook_that_fails() {
    let run = Recovery::new(Dies::Begin, fails, false);
    assert_eq!(run.process(), (vec![], vec!["no quota service".to_owned()]));
    assert!(run.ran().is_empty());
}
