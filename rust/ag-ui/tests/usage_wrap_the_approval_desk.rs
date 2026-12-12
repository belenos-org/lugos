// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/wrap-the-approval-desk.test.ts
//!
//! Task: give the router an approval desk of your own, such as `ApprovalDesk` behind a rule of the
//! newsroom or an audited one, and know what the browser gets when it refuses an answer. Implement
//! `AguiDesk` over it. The router writes answers through `answer` only after every other check, and
//! an outcome other than `Ok` or `Expired` stops the resume with its status, before the run is
//! claimed: `Forbidden` 403, `Invalid` 400, `Missing` 404, `Conflict` 409. A desk that no longer
//! holds the run's state when the router asks for its resume options gives 404.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_ag_ui::{AguiDesk, AguiRouterOptions, AguiStart, Serve, agui_router};
use lugos_core::{AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalWrite, BoxError};
use lugos_hitl::{
    AnswerInput, AnswerOutcome, ApprovalDesk, RecordOptions, ResumeReadiness, memory_approval_store,
};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::router::{
    Answered, Log, MovableClock, agent_over, approval_tool, approvals, approve, desk_over,
    resume_request, run_request, send, text_turn, tool_turn,
};
use support::{Tasks, done};

/// What happens at this desk before an answer is written.
#[derive(Clone)]
enum Rule {
    /// Nothing: the desk below answers.
    Open,
    /// Every answer gets this outcome: a publishing freeze, or what a store of yours found.
    Refuse(AnswerOutcome),
    /// Another reviewer denies the request first.
    Raced,
    /// The run's state is gone when the run is about to resume.
    Lost,
}

/// The desk of `lugos-hitl`, behind a rule that can change.
struct NewsDesk {
    desk: Arc<ApprovalDesk>,
    rule: Mutex<Rule>,
}

impl NewsDesk {
    fn rule(&self) -> Rule {
        self.rule.lock().expect("unpoisoned").clone()
    }
}

impl AguiDesk for NewsDesk {
    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        input: AnswerInput,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>> {
        async move {
            match self.rule() {
                Rule::Refuse(outcome) => return Ok(outcome),
                Rule::Raced => {
                    let reason = Some("No.".to_owned());
                    let answer = ApprovalAnswer::Denied { reason, action: None };
                    let denial = AnswerInput { actor: "chief".to_owned(), answer };
                    self.desk.answer(request_id, denial).await?;
                }
                Rule::Open | Rule::Lost => {}
            }
            self.desk.answer(request_id, input).await
        }
        .boxed()
    }

    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
        agent: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>> {
        if matches!(self.rule(), Rule::Lost) {
            return done(ResumeReadiness::Missing);
        }
        self.desk.resume_options(run_id, Some(agent)).boxed()
    }

    // The rest goes to the desk below as it is.

    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        self.desk.get(request_id).boxed()
    }

    fn run_agent<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        self.desk.run_agent(run_id).boxed()
    }

    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: &'a RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>> {
        self.desk.record(events, options).boxed()
    }

    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>> {
        self.desk.release(run_id, version).boxed()
    }

    fn queue<'a>(
        &'a self,
        assignee: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.desk.queue(assignee).boxed()
    }
}

/// A newsroom behind `desk`, with one run waiting for the approval of `request`.
struct Newsroom {
    tasks: Tasks,
    serve: Serve,
    desk: Arc<NewsDesk>,
    log: Log,
    request: String,
}

fn newsroom(rule: Rule) -> Newsroom {
    let (tasks, log) = (Tasks::default(), Log::default());
    let desk = desk_over(&Arc::new(memory_approval_store()), &MovableClock::new(0));
    let desk = Arc::new(NewsDesk { desk, rule: Mutex::new(rule) });
    let script = [tool_turn(&["publish"]), text_turn(&["Published."])].concat();
    let tools = vec![approval_tool("publish", &log)];
    let writer = agent_over(Arc::new(fake_model(script)), "writer", tools, None);
    let start = |_| done(AguiStart::new("Publish the harbour article.", String::new()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    options.approvals = Some(approvals(desk.clone()));
    let serve = agui_router(options).expect("a router");
    let request = send(&tasks, &serve, run_request("editor", "r1")).interrupts().remove(0);
    Newsroom { tasks, serve, desk, log, request }
}

impl Newsroom {
    fn approve(&self) -> Answered {
        let entries = [approve(&self.request)];
        send(&self.tasks, &self.serve, resume_request("writer", Some("editor"), "r2", &entries))
    }

    fn record(&self) -> Value {
        json!(self.tasks.block_on(self.desk.desk.get(&self.request)).expect("a read"))
    }
}

/// given a desk wrapped with a publishing freeze that refuses every answer as forbidden, desks that
/// refuse an answer as invalid, find the record gone (missing) or meet another writer first
/// (conflict), and a desk that no longer holds the run’s state, when the editor approves, then 403,
/// 400, 404, 409 and 404 with nothing run; once the freeze is lifted, the same approval runs the
/// tool
#[test]
fn a_desk_may_refuse_an_answer() {
    let shop = newsroom(Rule::Refuse(AnswerOutcome::Forbidden));
    assert_eq!(shop.approve().status, 403);
    assert_eq!(shop.record()["status"], "pending");
    assert!(shop.log.started().is_empty());

    *shop.desk.rule.lock().expect("unpoisoned") = Rule::Open; // the freeze is lifted
    assert!(shop.approve().succeeded());
    assert_eq!(shop.log.ran(), ["publish"]);

    // Other refusals a desk may give, each with its status.
    for (outcome, status) in [(AnswerOutcome::Invalid, 400), (AnswerOutcome::Missing, 404)] {
        let refusing = newsroom(Rule::Refuse(outcome));
        assert_eq!(refusing.approve().status, status);
        assert_eq!(refusing.record()["status"], "pending");
        assert!(refusing.log.started().is_empty());
    }

    // Another reviewer denies the request between the router's checks and its write.
    let raced = newsroom(Rule::Raced);
    assert_eq!(raced.approve().status, 409);
    let record = raced.record();
    assert_eq!((&record["status"], &record["answeredBy"]), (&json!("denied"), &json!("chief")));
    assert!(raced.log.started().is_empty());

    // The desk no longer holds the run's state when the router asks for its resume options.
    let lost = newsroom(Rule::Lost);
    assert_eq!(lost.approve().status, 404);
    assert!(lost.log.started().is_empty());
}
