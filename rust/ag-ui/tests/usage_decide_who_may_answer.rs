// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/decide-who-may-answer.test.ts
//!
//! Task: decide who may answer an approval request, with the hooks of `AguiApprovals`: `actor`
//! (who calls), `can_answer` (may this actor give this answer to this request), `assign` (who is
//! asked, for how long) and `on_refusal` (an audit of what was refused). Every refusal writes
//! nothing, so the right resume still works afterwards.

mod support;

use futures::FutureExt;
use lugos_ag_ui::{
    ActorFn, AguiActor, AguiApprovals, AguiAssignContext, AguiRefusal, AguiRouterOptions,
    AguiStart, AguiStartContext, AssignFn, CanAnswerFn, OnRefusalFn, Serve, agui_router,
};
use lugos_core::ApprovalAnswer;
use lugos_hitl::{RecordOptions, memory_approval_store};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::router::{
    Answered, DAY, Log, MovableClock, agent, approval_tool, approve, desk_over, raw, resolved,
    resuming, send, text_turn, tool_turn,
};
use support::{Seen, Tasks, done, push, respond, run_body, seen, yield_now};

/// Your session lookup; a header stands for it here.
fn session() -> ActorFn {
    Arc::new(|request| {
        let user = request.headers.iter().find(|(name, _)| name == "x-actor");
        done(match user {
            Some((_, user)) => user.clone().into(),
            None => AguiActor::Respond(respond(401, "Sign in first.")),
        })
    })
}

/// Every request goes to the editor, for a day.
fn to_the_editor() -> AssignFn {
    Arc::new(|_, _| done(RecordOptions::new(["editor"], DAY)))
}

/// An application whose tools need approval, with its policies; `limit` refuses resumes.
struct Newsroom {
    tasks: Tasks,
    serve: Serve,
    log: Log,
    limit: Arc<Mutex<Option<u16>>>,
    refusals: Seen<AguiRefusal>,
}

fn newsroom(tools: &'static [&'static str], can_answer: CanAnswerFn, assign: AssignFn) -> Newsroom {
    let (tasks, log, limit) =
        (Tasks::default(), Log::default(), Arc::<Mutex<Option<u16>>>::default());
    let limits = limit.clone();
    let start = move |ctx: AguiStartContext| {
        if let Some(status) = limits.lock().expect("unpoisoned").filter(|_| ctx.resuming) {
            return done(respond(status, "Too many resumes.").into()); // for example a rate limit
        }
        // A scripted model per run: a new one asks for one tool call per tool, a resumed one ends.
        let script = if ctx.resuming { text_turn(&["Done."]) } else { tool_turn(tools) };
        let mut start = AguiStart::new("Publish the summary.", String::new());
        start.model = Some(Arc::new(fake_model(script)));
        done(start.into())
    };
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    let writing = tools.iter().map(|name| approval_tool(name, &log)).collect();
    options.agents.insert("writer".to_owned(), Arc::new(agent("writer", writing, None)));
    let desk = desk_over(&Arc::new(memory_approval_store()), &MovableClock::new(0));
    let mut approvals = AguiApprovals::new(desk);
    approvals.actor = Some(session());
    approvals.can_answer = Some(can_answer);
    approvals.assign = Some(assign);
    // What the router refuses before the desk, for your audit: the desk never hears of it.
    let refusals = Seen::default();
    let audit = refusals.clone();
    let on_refusal: OnRefusalFn = Arc::new(move |refusal| {
        push(&audit, refusal);
        done(())
    });
    approvals.on_refusal = Some(on_refusal);
    options.approvals = Some(approvals);
    Newsroom { serve: agui_router(options).expect("a router"), tasks, log, limit, refusals }
}

impl Newsroom {
    fn post(&self, user: Option<&str>, body: &Value) -> Answered {
        send(&self.tasks, &self.serve, raw("POST", "/agents/writer/runs", user, body))
    }

    /// `user` starts a run, which waits for approval; the request ids of its interrupt.
    fn requests(&self, user: &str) -> Vec<String> {
        self.post(Some(user), &run_body("r1")).interrupts()
    }

    fn resume(&self, user: Option<&str>, entries: &[Value]) -> Answered {
        self.post(user, &resuming("r2", entries))
    }

    /// The statuses of the requests in `user`'s queue.
    fn queue(&self, user: &str) -> Vec<Value> {
        let queue = raw("GET", "/approvals", Some(user), &Value::Null);
        let queue = send(&self.tasks, &self.serve, queue);
        let queue: Vec<Value> = serde_json::from_str(&queue.text).expect("a queue");
        queue.iter().map(|record| record["status"].clone()).collect()
    }
}

/// given a pending request and a canAnswer letting editors approve as is only, when resumes come
/// with no user, a refused user, an edit, an unknown request, one twice, two runs, a 429 start or a
/// non-true consent, then 401, 403, 403, 404, 400, 400, 429 and 403 write nothing, and an approval
/// runs the tool
#[test]
fn every_refusal_writes_nothing() {
    // `can_answer` sees the answer the actor would give: here, editors may approve as is only.
    // It consents with `true` alone; the other values of the reference are no `bool`.
    let consents = Arc::new(Mutex::new(true));
    let consent = consents.clone();
    let approve_only: CanAnswerFn = Arc::new(move |actor, _, answer| {
        let as_is = matches!(answer, ApprovalAnswer::Approved { input: None, .. });
        done(*consent.lock().expect("unpoisoned") && actor == "editor" && as_is)
    });
    let app = newsroom(&["publish"], approve_only, to_the_editor());
    let id = &app.requests("alice")[0];
    let other = &app.requests("alice")[0];
    let editor = Some("editor");

    // The actor hook runs before any lookup, so an anonymous caller learns nothing about ids.
    assert_eq!(app.resume(None, &[approve("no-such-request")]).text, "Sign in first.");
    // The writer is not an editor: the policy refuses the writer.
    assert_eq!(app.resume(Some("alice"), &[approve(id)]).status, 403);
    // An editor may not edit the input.
    let edited = resolved(id, json!({ "answer": "approved", "input": { "slug": "final" } }));
    assert_eq!(app.resume(editor, &[edited]).status, 403);
    // One unknown request fails the whole resume, even beside a known one.
    let unknown = app.resume(editor, &[approve(id), approve("no-such-request")]);
    assert_eq!((unknown.status, &*unknown.text), (404, "The request or its run is unknown."));
    // One resume answers each request once, and only requests of one run.
    assert_eq!(app.resume(editor, &[approve(id), approve(id)]).status, 400);
    assert_eq!(app.resume(editor, &[approve(id), approve(other)]).status, 400);
    // `start` runs after every check, and its response is sent as is.
    *app.limit.lock().expect("unpoisoned") = Some(429);
    assert_eq!(app.resume(editor, &[approve(id)]).status, 429);
    *app.limit.lock().expect("unpoisoned") = None;
    *consents.lock().expect("unpoisoned") = false;
    assert_eq!(app.resume(editor, &[approve(id)]).status, 403);
    *consents.lock().expect("unpoisoned") = true;
    assert_eq!(app.queue("editor"), ["pending", "pending"]);
    assert!(app.log.started().is_empty());
    // The audit heard of each refusal but the caller's own responses, 401 and 429.
    let refusals = seen(&app.refusals);
    let statuses: Vec<u16> = refusals.iter().map(|refusal| refusal.status).collect();
    assert_eq!(statuses, [403, 403, 404, 400, 400, 403]);
    let writer = AguiRefusal {
        status: 403,
        actor: "alice".to_owned(),
        run_id: Some("writer-1".to_owned()),
        request_ids: vec![id.clone()],
    };
    assert_eq!(refusals[0], writer);

    assert!(app.resume(editor, &[approve(id)]).succeeded());
    assert_eq!(app.log.ran(), ["publish"]);
}

/// given a policy per tool read asynchronously and an assign that routes by the asking actor, when
/// a run asks for both tools, then each reviewer answers their own request, answering both as the
/// editor gets 403, the tools run once, and a run without a user ends with interrupt_not_recorded
#[test]
fn each_reviewer_answers_their_own_request() {
    // The hooks are asynchronous, for example to read a database; a hook of another type, such as
    // an `assign` that gives a list of users, does not compile.
    let by_tool: CanAnswerFn = Arc::new(|actor, record, _| {
        async move {
            yield_now().await;
            let reviewer = match record.tool_name.as_deref() {
                Some("publish") => "editor",
                _ => "archivist",
            };
            Ok(actor == reviewer)
        }
        .boxed()
    });
    // `assign` sees the interrupt events and who raised them: interns' requests also go to a mentor.
    let assign: AssignFn = Arc::new(|_, AguiAssignContext { actor, .. }| {
        let mentor = (actor == "intern").then_some("mentor");
        done(RecordOptions::new(["editor", "archivist"].into_iter().chain(mentor), DAY))
    });
    let app = newsroom(&["publish", "archive"], by_tool, assign);
    let [publish, archive] = &app.requests("intern")[..] else { panic!("not two requests") };
    assert_eq!(app.queue("mentor"), ["pending", "pending"]);

    // `can_answer` must consent to every entry: the editor may not archive.
    let both = [approve(publish), approve(archive)];
    assert_eq!(app.resume(Some("editor"), &both).status, 403);
    assert_eq!(app.queue("editor"), ["pending", "pending"]);

    // Each reviewer answers their own request; the run goes on once both are answered.
    let partial = app.resume(Some("editor"), &[approve(publish)]);
    assert_eq!(partial.interrupts(), [archive.as_str()]);
    assert!(app.log.started().is_empty());
    assert!(app.resume(Some("archivist"), &[approve(archive)]).succeeded());
    assert_eq!(app.log.ran(), ["publish", "archive"]);

    // Without a user, nobody could be asked: nothing is recorded and the run says so.
    let anonymous = app.post(None, &run_body("r3"));
    assert_eq!(anonymous.last()["type"], "RUN_ERROR");
    assert_eq!(anonymous.last()["code"], "interrupt_not_recorded");
    assert!(app.queue("editor").is_empty());
}

/// given a pending request, when the browser sends a malformed answer (an approval with another
/// key, a denial whose reason is not text, a form answer on a tool approval), then each gets 400
/// before canAnswer is asked, the request stays pending, and nothing runs
#[test]
fn a_malformed_answer_never_reaches_the_policy() {
    let consulted = Seen::default();
    let asked = consulted.clone();
    let policy: CanAnswerFn = Arc::new(move |actor, _, _| {
        let editor = actor == "editor";
        push(&asked, actor);
        done(editor)
    });
    let app = newsroom(&["publish"], policy, to_the_editor());
    let id = &app.requests("alice")[0];
    for payload in [
        json!({ "answer": "approved", "reason": "Looks fine." }),
        json!({ "answer": "denied", "reason": 42 }),
        json!({ "action": "decline" }),
        json!({ "slug": "draft" }),
        json!("approved"),
    ] {
        let refused = app.resume(Some("editor"), &[resolved(id, payload.clone())]);
        assert_eq!(
            (refused.status, &*refused.text),
            (400, "The resume entries are not valid."),
            "{payload}"
        );
    }
    assert!(seen(&consulted).is_empty());
    assert_eq!(app.queue("editor"), ["pending"]);
    assert!(app.log.started().is_empty());
}
