// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Paths, methods, the body limit and headers (ADR 0029, section 5): what axum answers itself, and
//! what reaches the hooks.

mod support;

use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures::stream::{self, StreamExt};
use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext, agui_router};
use lugos_axum::lugos_router;
use lugos_core::{AbortSignal, ErrorCode, HttpRequest};
use lugos_hitl::memory_approval_store;
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::{
    Log, Queue, Tasks, agent, approvals, call, done, fixture_agent, header, options, post, push,
    request, respond, run_body, says, seen, send,
};

/// A prefix that itself holds `/agents/`.
const PREFIX: &str = "/v1/agents/team";

type Requests = Arc<Mutex<Vec<HttpRequest>>>;

/// Options that serve `names`, each saying hello once, and keep the requests `start` received.
fn recording(tasks: &Tasks, names: &[&str]) -> (AguiRouterOptions, Requests) {
    let requests = Requests::default();
    let received = Arc::clone(&requests);
    let start = move |ctx: AguiStartContext| {
        push(&received, (*ctx.request).clone());
        done(AguiStart::new("Hello", ()).into())
    };
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    for (index, route) in names.iter().enumerate() {
        let served = agent(&format!("agent-{index}"), vec![says("Hello.")], Vec::new());
        options.agents.insert((*route).to_owned(), Arc::new(served));
    }
    (options, requests)
}

/// FR-PLG12: given agents named `x?y`, `a%2Fb`, `b` and what a lenient decoder would read in
/// `%zz` and `%ff`, when runs are sent under a prefix that itself contains `/agents/` and to the
/// router of lugos-ag-ui, then both answer alike, and a hook reads the URL without the prefix,
/// encoded as it was sent, with its query
#[test]
fn a_name_answers_as_in_lugos_ag_ui() {
    let names = ["x?y", "a%2Fb", "b", "%zz", "\u{fffd}"];
    let cases = [
        ("x%3Fy", 200),
        ("a%2Fb", 200),
        ("b?from=page&to=%2F", 200),
        ("a%2fb", 404),
        ("%zz", 404),
        ("%ff", 404),
        ("a%", 404),
    ];
    for (sent, status) in cases {
        let tasks = Tasks::default();
        let (options, requests) = recording(&tasks, &names);
        let app = Router::new().nest(PREFIX, lugos_router(options).expect("a router"));
        let (name, query) = sent.split_once('?').unwrap_or((sent, ""));
        let query = if query.is_empty() { String::new() } else { format!("?{query}") };
        let path = format!("/agents/{name}/runs{query}");
        let body = run_body("r1");
        let mut posted = post(&format!("{PREFIX}{path}"), "alice", &body);
        posted.headers_mut().insert("host", HeaderValue::from_static("shop.test:8080"));

        let got = send(&tasks, &app, posted);

        assert_eq!(got.status, status, "{sent}: {got:?}");
        let urls: Vec<String> = seen(&requests).into_iter().map(|request| request.url).collect();
        let url = format!("http://shop.test:8080{path}");
        assert_eq!(urls, if status == 200 { vec![url.clone()] } else { Vec::new() });

        let serve = agui_router(recording(&tasks, &names).0).expect("a router");
        let headers = vec![("content-type".to_owned(), "application/json".to_owned())];
        let (method, body) = ("POST".to_owned(), body.into_bytes());
        let direct = HttpRequest { method, url, headers, body };
        let direct = tasks.block_on(serve(direct, AbortSignal::default()));
        let text = tasks.block_on(axum::body::to_bytes(Body::from_stream(direct.body), usize::MAX));
        assert_eq!((direct.status, text.expect("a body")), (got.status, got.text.into()), "{sent}");
    }
}

/// A `Host` that holds a path names no other agent, and an absolute target keeps its origin.
#[test]
fn a_host_is_never_read_as_a_path() {
    let cases = [
        ("", "evil.test/agents/rival/runs?", "/agents/b/runs"),
        ("", "shop.test", "http://shop.test/agents/b/runs"),
        ("https://lugos.test", "shop.test", "https://lugos.test/agents/b/runs"),
    ];
    for (origin, host, url) in cases {
        let tasks = Tasks::default();
        let (options, requests) = recording(&tasks, &["b", "rival"]);
        let app = lugos_router(options).expect("a router");
        let mut posted = post(&format!("{origin}/agents/b/runs"), "alice", &run_body("r1"));
        posted.headers_mut().insert("host", HeaderValue::from_static(host));
        let got = send(&tasks, &app, posted);
        assert!(got.text.contains("agent-0"), "{got:?}");
        assert_eq!(seen(&requests)[0].url, url);
    }
}

/// given a router merged into an application beside a route of its own, with and without
/// approvals, when other paths and methods are sent, then axum answers 404 and 405 with no body and
/// no agent runs, the queue's path is unknown without approvals, and `HEAD` of the queue answers as
/// its `GET` with no body
#[test]
fn other_paths_and_methods_are_axum_s() {
    let (tasks, queue, log) = (Tasks::default(), Queue::default(), Log::default());
    let mut without = options(&tasks, &queue);
    without.agents.insert("writer".to_owned(), Arc::new(fixture_agent("writer", &log)));
    let mut with = options(&tasks, &queue);
    let consents = Arc::new(AtomicBool::new(true));
    with.approvals = Some(approvals(&Arc::new(memory_approval_store()), &consents));
    let own = get(|| async { "ok" });
    let app = Router::new()
        .route("/health", own)
        .merge(lugos_router(without).expect("a router"))
        .nest("/with", lugos_router(with).expect("a router"));
    let cases = [
        ("GET", "/health", 200, "ok"),
        ("GET", "/agents/writer/runs", 405, ""),
        ("PUT", "/agents/writer/runs", 405, ""),
        ("POST", "/agents/writer/runs/", 404, ""),
        ("POST", "/agents/a/b/runs", 404, ""),
        // axum matches an empty name, which lugos refuses.
        ("POST", "/agents//runs", 404, "Not found."),
        ("POST", "/elsewhere", 404, ""),
        ("GET", "/approvals", 404, ""),
        ("GET", "/with/approvals", 200, "[]"),
        ("HEAD", "/with/approvals", 200, ""),
        ("POST", "/with/approvals", 405, ""),
        ("POST", "/with/agents/writer/runs", 404, "Unknown agent."),
    ];
    for (method, path, status, text) in cases {
        let headers = [("x-actor", "editor"), ("content-type", "application/json")];
        let got = send(&tasks, &app, request(method, path, &headers, &run_body("r1")));
        assert_eq!((method, path, got.status, &*got.text), (method, path, status, text));
    }
    assert!(seen(&log.started).is_empty());
}

/// FR-PLG12: given the application's DefaultBodyLimit, and none, when a body above it is sent,
/// declared or not, then axum answers 413 and no hook runs, and a body above axum's own 2 MB is
/// served once the application raises the limit
#[test]
fn a_body_above_the_limit_runs_nothing() {
    let large = format!("{}{}", run_body("r1"), " ".repeat(2 * 1024 * 1024));
    let small = run_body("r1");
    let cases = [
        (Some(DefaultBodyLimit::max(20)), &small, 413),
        (Some(DefaultBodyLimit::max(small.len())), &small, 200),
        (None, &large, 413),
        (Some(DefaultBodyLimit::max(large.len())), &large, 200),
    ];
    for (limit, body, status) in cases {
        for declared in [false, true] {
            let tasks = Tasks::default();
            let (options, requests) = recording(&tasks, &["b"]);
            let mut app = Router::new().nest(PREFIX, lugos_router(options).expect("a router"));
            if let Some(limit) = limit {
                app = app.layer(limit);
            }
            let mut posted = post(&format!("{PREFIX}/agents/b/runs"), "alice", body);
            if declared {
                posted.headers_mut().insert("content-length", body.len().into());
            }
            let got = send(&tasks, &app, posted);
            assert_eq!(got.status, status, "{}", got.text);
            assert_eq!(seen(&requests).len(), usize::from(status == 200));
        }
    }
}

/// given an authentication layer of the application, when it refuses a caller, then the caller gets
/// its answer, the body is not read and no hook runs, and an accepted caller is served with the
/// body, and with the header the layer added
#[test]
fn a_layer_answers_before_any_hook() {
    async fn authenticate(mut request: Request, next: Next) -> Response {
        if request.headers().get("authorization").is_none_or(|sent| sent != "Bearer demo") {
            return (StatusCode::UNAUTHORIZED, "Who are you?").into_response();
        }
        request.headers_mut().insert("x-user", HeaderValue::from_static("alice"));
        next.run(request).await
    }
    let tasks = Tasks::default();
    let (options, requests) = recording(&tasks, &["b"]);
    let lugos = lugos_router(options).expect("a router").layer(middleware::from_fn(authenticate));
    let app = Router::new().nest("/lugos", lugos);
    let posted = |token: &str| {
        let read = Arc::new(AtomicBool::new(false));
        let reading = Arc::clone(&read);
        let body = stream::iter([run_body("r1")]).map(move |body| {
            reading.store(true, Ordering::SeqCst);
            Ok::<_, Infallible>(body)
        });
        let headers = [("content-type", "application/json"), ("authorization", token)];
        let mut posted = request("POST", "/lugos/agents/b/runs", &headers, "");
        *posted.body_mut() = Body::from_stream(body);
        (posted, read)
    };

    let (refused, read) = posted("Bearer other");
    let got = send(&tasks, &app, refused);
    assert_eq!((got.status, &*got.text), (401, "Who are you?"));
    assert!(!read.load(Ordering::SeqCst) && seen(&requests).is_empty());

    let (accepted, read) = posted("Bearer demo");
    assert_eq!(send(&tasks, &app, accepted).status, 200);
    assert!(read.load(Ordering::SeqCst));
    let [received] = &seen(&requests)[..] else { panic!("not one request") };
    assert_eq!(header(received, "x-user").as_deref(), Some("alice"));
    assert_eq!(received.body, run_body("r1").into_bytes());
}

/// given a request with a repeated header and one whose bytes are not UTF-8, and a hook that
/// answers with the same, when they pass through axum, then no value is lost either way: each is
/// read and written as ISO 8859-1
#[test]
fn no_header_is_lost() {
    let tasks = Tasks::default();
    let requests = Requests::default();
    let received = Arc::clone(&requests);
    let start = move |ctx: AguiStartContext| {
        push(&received, (*ctx.request).clone());
        let headers = [("set-cookie", "a=1"), ("set-cookie", "b=2"), ("x-name", "caf\u{e9}")];
        done(respond(402, &headers, "Pay first.").into())
    };
    let mut options = AguiRouterOptions::<()>::new(start, tasks.spawn());
    options.agents.insert("b".to_owned(), Arc::new(agent("b", Vec::new(), Vec::new())));
    let app = lugos_router(options).expect("a router");
    let mut posted = post("/agents/b/runs", "alice", &run_body("r1"));
    let cafe = HeaderValue::from_bytes(b"caf\xe9").expect("a value");
    posted.headers_mut().append("x-team", HeaderValue::from_static("desk"));
    posted.headers_mut().append("x-team", HeaderValue::from_static("press"));
    posted.headers_mut().append("x-name", cafe.clone());

    let response = tasks.block_on(call(&app, posted));

    let received = seen(&requests).remove(0);
    let all = |name: &str| {
        let named = received.headers.iter().filter(|(given, _)| given == name);
        named.map(|(_, value)| value.clone()).collect::<Vec<_>>()
    };
    assert_eq!(all("x-team"), ["desk", "press"]);
    assert_eq!(all("x-name"), ["caf\u{e9}"]);
    assert_eq!(response.status(), 402);
    let cookies: Vec<&HeaderValue> = response.headers().get_all("set-cookie").iter().collect();
    assert_eq!(cookies, ["a=1", "b=2"]);
    assert_eq!(response.headers()["x-name"], cafe);
}

/// A hook's response that HTTP cannot carry is a failure, with a fixed text.
#[test]
fn a_response_http_cannot_carry_is_a_failure() {
    let cases: [(u16, &str, &str); 4] =
        [(99, "x-a", "b"), (200, "x a", "b"), (200, "x-a", "b\nc"), (200, "x-a", "\u{20ac}")];
    for (status, name, value) in cases {
        let tasks = Tasks::default();
        let start = move |_| done(respond(status, &[(name, value)], "secret").into());
        let mut options = AguiRouterOptions::<()>::new(start, tasks.spawn());
        options.agents.insert("b".to_owned(), Arc::new(agent("b", Vec::new(), Vec::new())));
        let app = lugos_router(options).expect("a router");
        let got = send(&tasks, &app, post("/agents/b/runs", "alice", &run_body("r1")));
        assert_eq!((got.status, &*got.text), (500, "The request could not be completed."));
    }
}

/// given a prefix in the options, approvals that miss a hook or two agents of one name, when the
/// router is built, then it fails with a `config_invalid` error
#[test]
fn a_router_fails_closed() {
    let tasks = Tasks::default();
    let prefixed = {
        let mut options = recording(&tasks, &["b"]).0;
        options.prefix = "/ai".to_owned();
        options
    };
    let missing = {
        let mut options = recording(&tasks, &["b"]).0;
        let consents = Arc::new(AtomicBool::new(true));
        let mut hooks = approvals(&Arc::new(memory_approval_store()), &consents);
        hooks.actor = None;
        options.approvals = Some(hooks);
        options
    };
    let shared = {
        let mut options = recording(&tasks, &[]).0;
        for route in ["one", "two"] {
            let twin = agent("twin", Vec::new(), Vec::new());
            options.agents.insert(route.to_owned(), Arc::new(twin));
        }
        options
    };
    for (options, said) in [(prefixed, "prefix"), (missing, "actor"), (shared, "'twin'")] {
        let error = lugos_router(options).expect_err("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert!(error.message.contains(said), "{error}");
    }
}
