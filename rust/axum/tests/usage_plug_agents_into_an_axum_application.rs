// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Task: plug agents into an axum application, behind its own authentication. `lugos_router` gives
//! an `axum::Router`: the application nests it under a prefix, beside its own routes and state,
//! and puts its layers around it. What the hooks do (start a run, record approvals, resume) is
//! shown by the usage tests of `lugos-ag-ui`, whose options this router takes unchanged.
//!
//! In production: `axum::serve(listener, app)` under tokio, with `|work| { tracker.spawn(work); }`
//! as `spawn`, so that the application can wait for its runs when it shuts down.

mod support;

use axum::Router;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use lugos_ag_ui::{AguiActor, AguiApprovals, AguiRouterOptions, AguiStart};
use lugos_axum::lugos_router;
use lugos_core::Effect;
use lugos_hitl::{DeskOptions, RecordOptions, create_approvals, memory_approval_store};
use lugos_testing::fixed_clock;
use std::sync::Arc;
use support::{
    APPROVED, Log, Tasks, agent, calls, done, header, json, request, resume_body, run_body, says,
    seen, send, text, tool,
};

/// Your session lookup: here the bearer token names the user. It answers before any hook of lugos
/// and before the body is read, and passes the user on in a header that a client cannot set.
async fn authenticate(mut request: Request, next: Next) -> Response {
    let user = request.headers().get("authorization").and_then(|sent| sent.to_str().ok());
    let user = user.and_then(|sent| sent.strip_prefix("Bearer "));
    let user = user.filter(|user| ["alice", "editor"].contains(user));
    let Some(user) = user.and_then(|user| HeaderValue::from_str(user).ok()) else {
        return (StatusCode::UNAUTHORIZED, "Who are you?").into_response();
    };
    request.headers_mut().insert("x-user", user);
    next.run(request).await
}

/// given an axum application with a state, a route of its own and an authentication, when a user
/// starts a run whose tool needs an approval, an editor reads the queue and approves, then the tool
/// runs once, and a caller without a session gets the application's 401
#[test]
fn agents_run_behind_the_application_s_authentication() -> Result<(), Box<dyn std::error::Error>> {
    let log = Log::default();
    let script = vec![calls("publish", r#"{"id":7}"#), says("Article 7 is online.")];
    let writer = agent("writer", script, vec![tool("publish", Effect::Write, &log)]);

    // Your adapters in production: a database store, the system clock.
    let clock = Arc::new(fixed_clock(0, 0));
    let desk = create_approvals(DeskOptions::new(Arc::new(memory_approval_store()), clock))?;
    let mut approvals = AguiApprovals::new(Arc::new(desk));
    // The header that `authenticate` wrote.
    approvals.actor = Some(Arc::new(|request| {
        done(AguiActor::Is(header(&request, "x-user").unwrap_or_default()))
    }));
    approvals.can_answer = Some(Arc::new(|actor, _, _| done(actor == "editor")));
    approvals.assign = Some(Arc::new(|_, _| done(RecordOptions::new(["editor"], 86_400_000))));

    let tasks = Tasks::default();
    let start = |_| done(AguiStart::new("Publish article 7.", ()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    options.approvals = Some(approvals);
    let lugos = lugos_router(options)?
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(middleware::from_fn(authenticate));

    // `with_state(())` fits the router to an application that has a state.
    let app: Router = Router::new()
        .route("/", get(|State(name): State<&'static str>| async move { name }))
        .nest("/lugos", lugos.with_state(()))
        .with_state("The newsroom");

    let ask = |method: &str, path: &str, user: &str, body: &str| {
        let token = format!("Bearer {user}");
        let headers = [("content-type", "application/json"), ("authorization", token.as_str())];
        send(&tasks, &app, request(method, path, &headers, body))
    };
    let runs = "/lugos/agents/writer/runs";
    assert_eq!(ask("GET", "/", "nobody", "").text, "The newsroom");
    let refused = ask("POST", runs, "nobody", &run_body("run-1"));
    assert_eq!((refused.status, &*refused.text), (401, "Who are you?"));

    ask("POST", runs, "alice", &run_body("run-1"));
    assert!(seen(&log.started).is_empty());
    let queue = json(&ask("GET", "/lugos/approvals", "editor", "").text);
    assert_eq!((&*text(&queue[0]["toolName"]), &queue[0]["input"]["id"]), ("publish", &7.into()));

    let resume = resume_body("run-2", &text(&queue[0]["requestId"]), APPROVED);
    assert_eq!(ask("POST", runs, "alice", &resume).status, 403);
    assert!(ask("POST", runs, "editor", &resume).text.contains("Article 7 is online."));
    assert_eq!(seen(&log.ended), ["publish"]);

    let large = " ".repeat(64 * 1024 + 1);
    assert_eq!(ask("POST", runs, "alice", &large).status, 413);
    Ok(())
}
