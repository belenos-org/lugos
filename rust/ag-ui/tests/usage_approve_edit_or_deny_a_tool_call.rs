// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/approve-edit-or-deny-a-tool-call.test.ts
//!
//! Task: approve, edit or deny a tool call that waits for a person, through a resume. This file
//! shows an edited input, a denial with a reason, a cancelled request, a request past its time to
//! live, and the per-run context and model a resume needs.

mod support;

use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext, Serve, agui_router};
use lugos_core::HttpRequest;
use lugos_hitl::memory_approval_store;
use lugos_testing::{FakeModel, fake_model};
use serde_json::{Value, json};
use std::sync::Arc;
use support::router::{
    Answered, DAY, FUTURE, Log, MovableClock, Queue, agent, approval_tool, approvals, approve,
    desk_over, raw, resolved, resuming, send, text_turn, tool_result_seen,
};
use support::{Seen, Tasks, done, push, reply, run_body, seen};

/// Builds the resume entry of an interrupt id.
type Entry = fn(&str) -> Value;

/// The application: the agent `writer` served under the route name `newsroom`.
struct Newsroom {
    tasks: Tasks,
    serve: Serve,
    clock: Arc<MovableClock>,
    models: Queue,
    published: Log,
    /// The actors `can_answer` was asked about.
    consulted: Seen<String>,
}

fn user_of(request: &HttpRequest) -> String {
    let user = request.headers.iter().find(|(name, _)| name == "x-actor");
    user.map_or_else(|| "anonymous".to_owned(), |(_, user)| user.clone())
}

fn newsroom() -> Newsroom {
    // The server's clock; seven milliseconds past the day, so that the expiry shows them.
    let clock = MovableClock::new(FUTURE + 7);
    let (tasks, models, published) = (Tasks::default(), Queue::default(), Log::default());
    let next = models.clone();
    // A resumed run inherits neither context nor model: `start` gives them again.
    let start = move |ctx: AguiStartContext| {
        let mut start = AguiStart::new("Publish the harbour article.", user_of(&ctx.request));
        start.model = next.lock().expect("unpoisoned").pop_front();
        done(start.into())
    };
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    // The route name is the application's; the run remembers its agent, `writer`.
    let writer = agent("writer", vec![approval_tool("publish", &published)], None);
    options.agents.insert("newsroom".to_owned(), Arc::new(writer));
    let mut hooks = approvals(desk_over(&Arc::new(memory_approval_store()), &clock));
    let consulted = Seen::default();
    let asked = consulted.clone();
    // Two reviewers: the editor and the chief editor.
    hooks.can_answer = Some(Arc::new(move |actor, _, _| {
        let reviewer = actor == "editor" || actor == "chief";
        push(&asked, actor);
        done(reviewer)
    }));
    options.approvals = Some(hooks);
    let serve = agui_router(options).expect("a router");
    Newsroom { tasks, serve, clock, models, published, consulted }
}

impl Newsroom {
    fn post(&self, user: &str, body: &Value) -> Answered {
        send(&self.tasks, &self.serve, raw("POST", "/agents/newsroom/runs", Some(user), body))
    }

    /// Alice starts a run whose model asks to publish each slug, one tool call each (`call-1`,
    /// `call-2`…).
    fn interrupted(&self, slugs: &[&str]) -> Answered {
        let calls = slugs.iter().zip(1..);
        let calls: Vec<(String, String)> = calls
            .map(|(slug, n)| (format!("call-{n}"), json!({ "slug": slug }).to_string()))
            .collect();
        let calls: Vec<(&str, &str, &str)> =
            calls.iter().map(|(id, input)| (id.as_str(), "publish", input.as_str())).collect();
        let model = Arc::new(fake_model(vec![reply(&[], &calls)]));
        self.models.lock().expect("unpoisoned").push_back(model);
        self.post("alice", &run_body("browser-run-1"))
    }

    /// The editor resumes with `entries`; the resumed model replies once and records what it saw.
    fn resume(&self, entries: &[Value]) -> (Answered, Arc<FakeModel>) {
        let model = Arc::new(fake_model(text_turn(&["Noted."])));
        self.models.lock().expect("unpoisoned").push_back(model.clone());
        (self.post("editor", &resuming("browser-run-2", entries)), model)
    }
}

/// given an interrupted run, when the editor denies it with a reason, cancels it, or approves it
/// past its time to live, then the tool never runs and the model receives a denied result whose
/// message is the reason, cancelled, or expired
#[test]
fn a_tool_call_that_nobody_approves_never_runs() {
    let answers: [(Entry, &str, u64); 3] = [
        (
            |id| resolved(id, json!({ "answer": "denied", "reason": "Embargo until Monday." })),
            "Embargo until Monday.",
            0,
        ),
        (|id| json!({ "interruptId": id, "status": "cancelled" }), "cancelled", 0),
        // A request past its time to live resumes as denied, whatever the answer.
        (approve, "expired", DAY + 1),
    ];
    for (entry, message, wait) in answers {
        let app = newsroom();
        let run = app.interrupted(&["harbour-festival"]);
        app.clock.set(FUTURE + 7 + wait);

        let (resumed, model) = app.resume(&[entry(&run.interrupts()[0])]);

        assert!(app.published.started().is_empty());
        let denied =
            json!({ "kind": "denied", "output": { "code": "denied", "message": message } });
        assert_eq!(tool_result_seen(&model, "call-1"), denied);
        assert!(resumed.succeeded());
    }
}

/// given a run that asks to publish two articles, when the editor approves the first with an edited
/// input, then the chief editor, the editor with that input changed inside a list, and the editor
/// as given resend it, then all but the last resend get 409 before canAnswer, and the last runs
/// both tool calls
#[test]
fn an_answer_is_given_once() {
    let app = newsroom();
    let run = app.interrupted(&["harbour-festval", "market-day"]);
    let [first, second] = &run.interrupts()[..] else { panic!("not two interrupts") };
    let expires_at = "2200-01-02T00:00:00.007Z";
    for listed in run.last()["outcome"]["interrupts"].as_array().expect("interrupts") {
        assert_eq!(listed["expiresAt"], expires_at);
    }
    assert!(app.published.started().is_empty()); // nothing runs before a person answers
    // The typo fixed, and tags added.
    let input = json!({ "slug": "harbour-festival", "tags": ["harbour", "summer"] });
    let edited = resolved(first, json!({ "answer": "approved", "input": input }));

    let (partial, model) = app.resume(&[edited.clone()]);

    // Nothing runs until every request of the run is answered.
    assert_eq!(partial.interrupts(), [second.as_str()]);
    assert_eq!(partial.last()["outcome"]["interrupts"][0]["expiresAt"], expires_at);
    assert!(model.requests().is_empty());
    assert!(app.published.started().is_empty());

    // A client restored from the queue sends every answer: an answer repeated unchanged is fine,
    // but only from the reviewer who gave it. The chief editor contradicts the editor's answer.
    let both = [edited, approve(second)];
    assert_eq!(app.post("chief", &resuming("browser-run-3", &both)).status, 409);
    assert!(!seen(&app.consulted).contains(&"chief".to_owned())); // refused before the policy

    // The editor's answer sent again with another input is another answer, even when the inputs
    // differ only inside a list.
    let asked = seen(&app.consulted).len();
    for input in [
        json!({ "slug": "harbour-festival", "tags": ["harbour"] }),
        json!({ "slug": "harbour-festival", "tags": { "0": "harbour", "1": "summer" } }),
        json!(["harbour-festival", ["harbour", "summer"]]),
    ] {
        let resend = resolved(first, json!({ "answer": "approved", "input": input }));
        let body = resuming("browser-run-4", &[resend, approve(second)]);
        assert_eq!(app.post("editor", &body).status, 409);
    }
    assert_eq!(seen(&app.consulted).len(), asked);
    assert!(app.published.started().is_empty());

    let last = app.resume(&both).0;

    assert!(last.succeeded());
    let published: Vec<Value> = seen(&app.published.ran)
        .iter()
        .map(|ran| json!([ran["input"]["slug"], ran["marker"]]))
        .collect();
    assert_eq!(published, [json!(["harbour-festival", "editor"]), json!(["market-day", "editor"])]);
}
