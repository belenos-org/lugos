// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/serve-agents-without-elysia.test.ts
//!
//! Task: serve agents, their approvals and the queue from any server. `agui_router` gives one
//! function of an `HttpRequest`: call it from your server's handler, or use the adapter of your
//! framework. `spawn` is where the work runs: `|work| { tokio::spawn(work); }` under tokio.

mod support;

use lugos_ag_ui::{
    AguiActor, AguiApprovals, AguiRouterOptions, AguiStart, AguiStartContext, agui_router,
};
use lugos_core::{AbortSignal, Effect, HttpRequest};
use lugos_hitl::{DeskOptions, RecordOptions, create_approvals, memory_approval_store};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Seen, Tasks, TestTool, done, push, read_text, reply, respond, run_body, scripted, seen,
};

fn request(method: &str, path: &str, user: &str, content_type: &str, body: &Value) -> HttpRequest {
    let headers = [("content-type", content_type), ("x-user", user)];
    HttpRequest {
        method: method.to_owned(),
        url: format!("http://localhost{path}"),
        headers: headers.map(|(name, value)| (name.to_owned(), value.to_owned())).to_vec(),
        body: body.to_string().into_bytes(),
    }
}

/// given an agent whose tool needs approval behind aguiRouter, when a user starts a run, an editor
/// reads the queue and approves, then the tool runs once, and a run not posted as JSON gets 415 and
/// an unknown path 404
#[test]
fn a_run_is_started_approved_and_resumed() -> Result<(), Box<dyn std::error::Error>> {
    let published = Seen::default();
    let publishing = published.clone();
    let publish = TestTool::new("publish", Effect::Write, move |ctx| {
        push(&publishing, ctx.call_id);
        done(json!("published").into())
    });
    let script = vec![
        reply(&[], &[("call-1", "publish", "{\"id\":7}")]),
        reply(&["Article 7 is online."], &[]),
    ];
    let writer = scripted(script, vec![Arc::new(publish)]).0;

    // Your adapters in production: a database store, the system clock.
    let store = Arc::new(memory_approval_store());
    let desk = create_approvals(DeskOptions::new(store, Arc::new(fixed_clock(0, 0))))?;
    let mut approvals = AguiApprovals::new(Arc::new(desk));
    // Your session, read from the request; here a header stands for it.
    approvals.actor = Some(Arc::new(|request| {
        let user = request.headers.iter().find(|(name, _)| name == "x-user");
        done(match user {
            Some((_, user)) => AguiActor::Is(user.clone()),
            None => AguiActor::Respond(respond(401, "Who are you?")),
        })
    }));
    approvals.can_answer = Some(Arc::new(|actor, _, _| done(actor == "editor")));
    approvals.assign = Some(Arc::new(|_, _| done(RecordOptions::new(["editor"], 86_400_000))));

    let tasks = Tasks::default();
    let start = |_: AguiStartContext| done(AguiStart::new("Publish article 7.", ()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    options.approvals = Some(approvals);
    options.prefix = "/ai".to_owned();
    let serve = agui_router(options)?;

    let send = |request: HttpRequest| {
        let response = tasks.block_on(serve(request, AbortSignal::default()));
        (response.status, tasks.block_on(read_text(response.body)))
    };
    let post = |user: &str, content_type: &str, body: &Value| {
        send(request("POST", "/ai/agents/writer/runs", user, content_type, body))
    };
    let json = "application/json";
    post("alice", json, &run_body("run-1"));
    assert!(seen(&published).is_empty());

    let (status, queue) = send(request("GET", "/ai/approvals", "editor", json, &Value::Null));
    assert_eq!(status, 200);
    let queue: Value = serde_json::from_str(&queue)?;
    assert_eq!(
        (&queue[0]["toolName"], &queue[0]["input"]),
        (&json!("publish"), &json!({ "id": 7 }))
    );
    assert_eq!(queue[0]["status"], "pending");

    let mut resume = run_body("run-2");
    resume["resume"] = json!([{
        "interruptId": queue[0]["requestId"],
        "status": "resolved",
        "payload": { "answer": "approved" },
    }]);
    assert_eq!(post("alice", json, &resume).0, 403);
    assert!(post("editor", json, &resume).1.contains("Article 7 is online."));
    assert_eq!(seen(&published), ["call-1"]);

    // A page on another site can post text/plain without a CORS preflight: it is refused.
    assert_eq!(post("alice", "text/plain", &run_body("run-3")).0, 415);
    let elsewhere = request("GET", "/elsewhere", "alice", json, &Value::Null);
    assert_eq!(send(elsewhere), (404, "Not found.".to_owned()));
    Ok(())
}
