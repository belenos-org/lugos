// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! What a question about a tool call keeps when the call runs again (ADR 0008, section 4, amended
//! on 12 December 2026): the input a human edited, and that an earlier attempt may have run. Each
//! run goes from process to process through the desk, over the same stores.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentOptions, ApprovalRecord, ApprovalStore, BoxError, Budget, Clock, Effect, IdGen,
    RunOptions, Tool, ToolContext, ToolElicitation, ToolOutput, ToolSpec, define_agent,
};
use lugos_hitl::{
    ApprovalDesk, DeskOptions, DurableRuns, MemoryApprovalStore, RecordOptions, ResumeReadiness,
    create_approvals, memory_approval_store, memory_run_store,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::durable::{Dying, begin_key};
use support::{
    MovableClock, answer, collect, from_json, interrupts, readiness_json, results, run_id_of,
    text_turn,
};

fn form() -> Value {
    json!({
        "message": "Sure?",
        "requestedSchema": {
            "type": "object", "properties": { "ok": { "type": "boolean" } }, "required": ["ok"],
        },
    })
}

/// What a case changes: by default the run is durable and its call needs approval.
#[derive(Default, Clone, Copy)]
struct Case {
    no_runs: bool,
    idempotent: bool,
    /// How many of the first attempts return a form.
    asks: usize,
    ungated: bool,
}

/// A tool that records its inputs, shared by the processes.
struct Pay {
    case: Case,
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
        self.case.idempotent
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(!self.case.ungated)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let mut ran = self.ran.lock().expect("unpoisoned");
        ran.push(input);
        let output = if ran.len() <= self.case.asks {
            ToolOutput::Elicitation(ToolElicitation::new(from_json(form())))
        } else {
            ToolOutput::Value(json!("paid"))
        };
        future::ready(Ok(output)).boxed()
    }
}

/// One run of one `pay` tool, resumed process after process over the same stores.
struct Lab {
    case: Case,
    clock: Arc<MovableClock>,
    store: Arc<MemoryApprovalStore>,
    durable: ApprovalDesk,
    plain: ApprovalDesk,
    ids: Arc<dyn IdGen>,
    started: bool,
    ran: Arc<Mutex<Vec<Value>>>,
    results: Vec<Value>,
}

impl Lab {
    fn new(case: Case) -> Self {
        let clock = MovableClock::new(1_000);
        let store = Arc::new(memory_approval_store());
        let plain = DeskOptions::new(store.clone(), clock.clone());
        let mut durable = DeskOptions::new(store.clone(), clock.clone());
        durable.runs = Some(DurableRuns {
            store: Arc::new(memory_run_store()),
            ids: Arc::new(sequential_ids("lease-")),
            lease_ms: 1_000,
        });
        Self {
            case,
            clock,
            store,
            durable: create_approvals(durable).expect("a valid desk"),
            plain: create_approvals(plain).expect("a valid desk"),
            ids: Arc::new(sequential_ids("id-")),
            started: false,
            ran: Arc::default(),
            results: Vec::new(),
        }
    }

    /// One process: it starts or resumes the run, and dies after its begin when `dies`.
    fn process(&mut self, dies: bool) {
        let call = from_json(json!([
            { "type": "tool-call", "callId": "c1", "name": "pay", "input": "{\"n\":1}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ]));
        let first = !std::mem::replace(&mut self.started, true);
        let turns = if first { vec![call, text_turn("ok")] } else { vec![text_turn("ok")] };
        let mut options = AgentOptions::default();
        options.name = "a".to_owned();
        options.tools = vec![Arc::new(Pay { case: self.case, ran: Arc::clone(&self.ran) })];
        options.clock = Some(Arc::new(fixed_clock(0, 0)));
        options.ids = Some(Arc::clone(&self.ids));
        let agent = define_agent(Arc::new(fake_model(turns)), Budget::new(4), options)
            .expect("a valid agent");
        let desk = if self.case.no_runs { &self.plain } else { &self.durable };
        let mut run = RunOptions::default();
        let events = if first {
            let port = (!self.case.no_runs).then(|| desk.durable_run().expect("a desk with runs"));
            run.durable = port.map(|port| mortal(port, dies));
            collect(agent.run("go", run))
        } else {
            self.clock.set(self.clock.now() + 2_000);
            let ready = block_on(desk.resume_options("id-1", None)).expect("read");
            let shown = readiness_json(&ready);
            let ResumeReadiness::Ready { resume, approvals, durable, .. } = ready else {
                panic!("not ready: {shown}")
            };
            run.durable = durable.map(|port| mortal(port, dies));
            collect(agent.resume(&resume, approvals, run))
        };
        assert_eq!(run_id_of(&events), "id-1");
        self.results.extend(results(&events).into_iter().map(|result| result.output));
        let asked = interrupts(&events);
        if !asked.is_empty() {
            let mut recording = RecordOptions::new(["u"], 1_000_000_000);
            recording.asker = Some("u".to_owned());
            block_on(desk.record(&asked, &recording)).expect("recorded");
        }
    }

    /// The pending request.
    fn question(&self) -> ApprovalRecord {
        block_on(self.store.pending_for(Some("u"))).expect("read").remove(0)
    }

    /// Answers the pending request.
    fn answer(&self, given: Value) {
        let id = self.question().request_id;
        let outcome = block_on(self.durable.answer(&id, answer("u", given))).expect("answered");
        assert_eq!(serde_json::to_value(outcome).expect("JSON")["kind"], "ok");
    }

    fn ran(&self) -> Vec<Value> {
        self.ran.lock().expect("unpoisoned").clone()
    }
}

fn mortal(port: Arc<dyn lugos_core::SavePort>, dies: bool) -> Arc<dyn lugos_core::SavePort> {
    Dying::new(port, move |save| dies && begin_key(save).is_some())
}

fn edit() -> Value {
    json!({ "answer": "approved", "input": { "n": 2 } })
}
fn approved() -> Value {
    json!({ "answer": "approved" })
}
fn filled() -> Value {
    json!({ "answer": "approved", "content": { "ok": true } })
}
fn declined() -> Value {
    json!({ "answer": "denied", "action": "decline" })
}

/// given a call approved with an edited input, when the process dies after the begin, once then
/// twice, and each question about its unknown outcome is approved, then every question shows the
/// edited input and the call runs with it, once
#[test]
fn an_edit_reaches_the_approved_retry_after_one_and_two_crashes() {
    for crashes in [1, 2] {
        let mut lab = Lab::new(Case::default());
        lab.process(false);
        lab.answer(edit());
        let mut asked = Vec::new();
        for _ in 0..crashes {
            lab.process(true);
            lab.process(false);
            asked.push(lab.question().input);
            lab.answer(approved());
        }
        lab.process(false);
        assert_eq!(
            (asked, lab.ran(), lab.results),
            (
                vec![Some(json!({ "n": 2 })); crashes],
                vec![json!({ "n": 2 })],
                vec![json!({ "editedInput": { "n": 2 }, "output": "paid" })],
            ),
            "{crashes} crashes"
        );
    }
}

/// given an idempotent call approved with an edited input, when the process dies after the begin,
/// then the recovery runs it again with the edited input
#[test]
fn an_edit_reaches_an_idempotent_call_run_again_by_the_recovery() {
    let mut lab = Lab::new(Case { idempotent: true, ..Case::default() });
    lab.process(false);
    lab.answer(edit());
    lab.process(true);
    lab.process(false);
    assert_eq!(lab.ran(), [json!({ "n": 2 })]);
}

/// given a call approved with an edited input that returns a form, with and without runs, when the
/// form is answered, then the form shows the edited input and the call runs again with it
#[test]
fn an_edit_reaches_the_call_after_the_form_it_returned() {
    for no_runs in [false, true] {
        let mut lab = Lab::new(Case { no_runs, asks: 1, ..Case::default() });
        lab.process(false);
        lab.answer(edit());
        lab.process(false);
        let asked = lab.question().input;
        lab.answer(filled());
        lab.process(false);
        assert_eq!(
            (asked, lab.ran()),
            (Some(json!({ "n": 2 })), vec![json!({ "n": 2 }), json!({ "n": 2 })]),
            "without runs: {no_runs}"
        );
    }
}

/// given a call that may have run and runs again, after an approved question or because it is
/// idempotent, when it returns a form and the human declines it, then the model reads
/// tool_outcome_unknown
#[test]
fn a_declined_form_says_that_the_call_may_have_run() {
    for idempotent in [false, true] {
        let mut lab = Lab::new(Case { idempotent, asks: 1, ungated: true, ..Case::default() });
        lab.process(true);
        lab.process(false);
        if !idempotent {
            lab.answer(approved());
            lab.process(false);
        }
        lab.answer(declined());
        lab.process(false);
        assert_eq!(
            lab.results,
            [json!({ "code": "tool_outcome_unknown", "message": "declined" })],
            "idempotent: {idempotent}"
        );
    }
}

/// given the same form, when the human fills it in, then the call runs again with the answer
#[test]
fn a_filled_form_runs_the_call_again() {
    let mut lab = Lab::new(Case { asks: 1, ungated: true, ..Case::default() });
    lab.process(true);
    lab.process(false);
    lab.answer(approved());
    lab.process(false);
    let asked = serde_json::to_value(lab.question()).expect("JSON");
    assert_eq!(asked["elicitation"], form());
    assert_eq!(asked["outcomeUnknown"], json!({ "key": "id-1:1:0" }));
    lab.answer(filled());
    lab.process(false);
    assert_eq!(lab.ran(), [json!({ "n": 1 }), json!({ "n": 1 })]);
    assert_eq!(lab.results, [json!("paid")]);
}

/// given a call that returned a form with no crash, once or twice, when the human declines the
/// last form, then the model reads denied
#[test]
fn a_declined_form_denies_when_nothing_crashed() {
    for forms in [1, 2] {
        let mut lab = Lab::new(Case { asks: forms, ungated: true, ..Case::default() });
        lab.process(false);
        for _ in 1..forms {
            lab.answer(filled());
            lab.process(false);
        }
        lab.answer(declined());
        lab.process(false);
        assert_eq!(lab.results, [json!({ "code": "denied", "message": "declined" })], "{forms}");
    }
}
