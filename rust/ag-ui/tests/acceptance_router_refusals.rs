// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/refusals.test.ts
//!
//! The router's own resume refusals reported through `on_refusal` (ADR 0020, section 5).

mod support;

use futures::FutureExt;
use futures::future;
use lugos_ag_ui::{
    AguiApprovals, AguiRefusal, AguiRouterOptions, AguiStart, AguiStartContext, CanAnswerFn,
    OnRefusalFn, Serve, agui_router,
};
use lugos_core::{AbortSignal, ErrorCode};
use lugos_hitl::{AnswerOutcome, memory_approval_store};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::router::{
    Answered, DeskDouble, FUTURE, Log, MovableClock, Policy, Queue, agent, approval_tool,
    approvals, approve, ask_input, call_turn, desk_over, editor_only, header_actor, logged_ask,
    resolved, resume_request, rule, run_request, send, text_turn, to_editor, tool_turn,
};
use support::{Latch, Script, Seen, Tasks, done, push, respond, seen, yield_now};

/// A router serving `writer` (approval tools `publish` and `archive`, and `ask`) and `rival`, with
/// a memory desk at 2200-01-01, whose calls `desk` counts.
struct Served {
    tasks: Tasks,
    serve: Serve,
    desk: Arc<DeskDouble>,
    log: Log,
    queue: Queue,
    policy: Arc<Mutex<Policy>>,
}

fn hooks(desk: Arc<DeskDouble>, on_refusal: Option<OnRefusalFn>) -> AguiApprovals {
    let mut hooks = approvals(desk);
    hooks.on_refusal = on_refusal;
    hooks
}

fn served(on_refusal: Option<OnRefusalFn>) -> Served {
    let (tasks, queue, log) = (Tasks::default(), Queue::default(), Log::default());
    let store = Arc::new(memory_approval_store());
    let desk = DeskDouble::new(desk_over(&store, &MovableClock::new(FUTURE)));
    let policy = Arc::new(Mutex::new(Policy {
        actor: header_actor(),
        can_answer: editor_only(),
        assign: to_editor(),
        refuse_resume: None,
    }));
    let (models, refusing) = (queue.clone(), policy.clone());
    let start = move |ctx: AguiStartContext| {
        let refused = refusing.lock().expect("unpoisoned").refuse_resume;
        if let Some(status) = refused.filter(|_| ctx.resuming) {
            return done(respond(status, "Slow down.").into());
        }
        let mut start = AguiStart::new("Publish.", "run".to_owned());
        start.model = models.lock().expect("unpoisoned").pop_front();
        done(start.into())
    };
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    for name in ["writer", "rival"] {
        let tools =
            vec![approval_tool("publish", &log), approval_tool("archive", &log), logged_ask(&log)];
        options.agents.insert(name.to_owned(), Arc::new(agent(name, tools, None)));
    }
    let mut hooks = hooks(desk.clone(), on_refusal);
    let policies = policy.clone();
    hooks.can_answer = Some(Arc::new(move |actor, record, answer| {
        let can_answer = policies.lock().expect("unpoisoned").can_answer.clone();
        can_answer(actor, record, answer)
    }));
    options.approvals = Some(hooks);
    let serve = agui_router(options).expect("a router");
    Served { tasks, serve, desk, log, queue, policy }
}

impl Served {
    fn next(&self, script: Script) {
        self.queue.lock().expect("unpoisoned").push_back(Arc::new(fake_model(script)));
    }

    fn new_run(&self, run_id: &str, script: Script) -> (Vec<String>, String) {
        self.next(script);
        let run = send(&self.tasks, &self.serve, run_request("author", run_id));
        (run.interrupts(), run.core_run_id())
    }

    fn resume_as(&self, agent: &str, actor: Option<&str>, entries: &[Value]) -> Answered {
        send(&self.tasks, &self.serve, resume_request(agent, actor, "resume", entries))
    }

    fn resume(&self, entries: &[Value]) -> Answered {
        self.resume_as("writer", Some("editor"), entries)
    }

    fn set_can_answer(&self, can_answer: CanAnswerFn) {
        self.policy.lock().expect("unpoisoned").can_answer = can_answer;
    }

    fn refuse_resumes(&self, status: Option<u16>) {
        self.policy.lock().expect("unpoisoned").refuse_resume = status;
    }
}

/// What every resume of FR-FU8 was answered, in order, on a fresh router, and the refusals the
/// hook should have heard of: the pre-desk refusals first (another agent's run, an unknown
/// request, two runs, an invalid payload, an elicitation answered by another actor, `can_answer`,
/// then an accepted resume and a contradicting answer), then those that are not reported (the
/// caller's 401 and 429, a failing `can_answer`, the desk's 400 on a write and 409 on an ended
/// run) and an accepted resume.
fn scenario(on_refusal: Option<OnRefusalFn>) -> (Vec<Answered>, Vec<AguiRefusal>) {
    let s = served(on_refusal);
    let (one_ids, one) = s.new_run("r1", tool_turn(&["publish", "archive"]));
    let (two_ids, two) = s.new_run("r2", tool_turn(&["publish"]));
    let (asked_ids, asked) = s.new_run("r3", call_turn(&[("ask", ask_input())]));
    let ([p, q], [o], [e]) = (&one_ids[..], &two_ids[..], &asked_ids[..]) else {
        panic!("other interrupts");
    };
    let both = [approve(p), approve(q)];
    let heard = |status, run_id: Option<&String>, ids: &[&str]| AguiRefusal {
        status,
        actor: "editor".to_owned(),
        run_id: run_id.cloned(),
        request_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
    };
    let (mut out, mut expected) = (Vec::new(), Vec::new());

    out.push(s.resume_as("rival", Some("editor"), &both));
    expected.push(heard(404, Some(&one), &[p, q]));
    out.push(s.resume(&[approve(p), approve("unknown")]));
    expected.push(heard(404, Some(&one), &[p, "unknown"]));
    out.push(s.resume(&[approve(p), approve(o)]));
    expected.push(heard(400, None, &[p, o]));
    out.push(s.resume(&[resolved(p, json!({ "answer": "maybe" })), approve(q)]));
    expected.push(heard(400, Some(&one), &[p, q]));
    out.push(s.resume(&[resolved(e, json!({ "action": "decline" }))]));
    expected.push(heard(403, Some(&asked), &[e]));
    let second = q.clone();
    s.set_can_answer(rule(move |_, record, _| record.request_id != second));
    out.push(s.resume(&both));
    expected.push(heard(403, Some(&one), &[p, q]));
    s.set_can_answer(editor_only());
    s.next(text_turn(&["Done."]));
    out.push(s.resume(&[approve(o)]));
    out.push(s.resume(&[resolved(o, json!({ "answer": "denied", "reason": "No." }))]));
    expected.push(heard(409, Some(&two), &[o]));

    out.push(s.resume_as("writer", None, &both));
    s.refuse_resumes(Some(429));
    out.push(s.resume(&both));
    s.refuse_resumes(None);
    s.set_can_answer(Arc::new(|_, _, _| {
        future::ready(Err("the policy service is down".into())).boxed()
    }));
    out.push(s.resume(&both));
    s.set_can_answer(editor_only());
    *s.desk.outcome.lock().expect("unpoisoned") = Some(AnswerOutcome::Invalid);
    out.push(s.resume(&both));
    *s.desk.outcome.lock().expect("unpoisoned") = None;
    out.push(s.resume(&[approve(o)]));
    s.next(text_turn(&["Done."]));
    out.push(s.resume(&both));
    (out, expected)
}

/// FR-FU8: given the Elysia plugin with approvals.onRefusal and resumes it refuses before the desk
/// (a record of another agent's run 404, each refusal of the resume plan 400, 403, 404 and 409, a
/// refusal by canAnswer 403), resumes refused by the desk, by the caller's actor or start Response,
/// by a throwing canAnswer (500), or accepted, then onRefusal given as a non-function, when the
/// resumes are posted and the plugin is built, then onRefusal is called once per pre-desk refusal,
/// before the response, with status, actor, runId when one run is known and the answers'
/// requestIds; it is not called for the others; without onRefusal every response is as today; a
/// non-function onRefusal is refused when the plugin is built, as a missing required hook is
#[test]
fn a_refusal_before_the_desk_is_reported_once() {
    let reported = Seen::default();
    let heard = reported.clone();
    let (with_hook, expected) = scenario(Some(Arc::new(move |refusal| {
        push(&heard, refusal);
        done(())
    })));
    let statuses: Vec<u16> = with_hook.iter().map(|answered| answered.status).collect();
    assert_eq!(statuses, [404, 404, 400, 400, 403, 403, 200, 409, 401, 429, 500, 400, 409, 200]);
    assert_eq!(seen(&reported), expected);

    // Without the hook, every response is the same, status and body.
    assert_eq!(scenario(None).0, with_hook);

    // Awaited before the response: the 403 waits for the hook.
    let (gate, order) = (Latch::new(), Seen::default());
    let (opened, heard) = (gate.signal(), order.clone());
    let s = served(Some(Arc::new(move |_| {
        let (opened, heard) = (opened.clone(), heard.clone());
        async move {
            push(&heard, "hook started");
            opened.fired().await;
            push(&heard, "hook done");
            Ok(())
        }
        .boxed()
    })));
    let (ids, _) = s.new_run("r1", tool_turn(&["publish"]));
    s.set_can_answer(rule(|_, _, _| false));
    let request = resume_request("writer", Some("editor"), "resume", &[approve(&ids[0])]);
    let mut pending = (s.serve)(request, AbortSignal::default());
    s.tasks.settle();
    assert_eq!(seen(&order), ["hook started"]);
    assert!((&mut pending).now_or_never().is_none());
    gate.abort();
    assert_eq!(s.tasks.block_on(pending).status, 403);
    assert_eq!(seen(&order), ["hook started", "hook done"]);

    // A missing hook is refused when the router is built; `on_refusal` is a function or nothing:
    // anything else does not compile.
    let build = |hooks: AguiApprovals| {
        let start = |_| done(AguiStart::new("Hi", ()).into());
        let mut options = AguiRouterOptions::<()>::new(start, s.tasks.spawn());
        options.approvals = Some(hooks);
        agui_router(options)
    };
    let mut missing = hooks(s.desk.clone(), None);
    missing.can_answer = None;
    assert_eq!(build(missing).err().expect("refused").code, ErrorCode::ConfigInvalid);
    assert!(build(hooks(s.desk.clone(), Some(Arc::new(|_| done(()))))).is_ok());
}

/// FR-FU9: given onRefusal that throws, and one that rejects, when a resume is refused before the
/// desk, then the plugin answers 500 (the desk is not called)
#[test]
fn a_refusal_nobody_could_report_is_a_failure() {
    let failing: [OnRefusalFn; 2] = [
        Arc::new(|_| future::ready(Err("the audit sink is down".into())).boxed()),
        Arc::new(|_| yield_now().map(|()| Err("the audit sink is down".into())).boxed()),
    ];
    for on_refusal in failing {
        let s = served(Some(on_refusal));
        let (ids, _) = s.new_run("r1", tool_turn(&["publish"]));
        s.set_can_answer(rule(|_, _, _| false));
        assert_eq!(s.resume(&[approve(&ids[0])]).status, 500);
        assert!(seen(&s.desk.calls).is_empty());
        let record = futures::executor::block_on(s.desk.desk.get(&ids[0])).expect("a read");
        assert_eq!(json!(record)["status"], "pending");
        assert!(s.log.started().is_empty());
    }
}
