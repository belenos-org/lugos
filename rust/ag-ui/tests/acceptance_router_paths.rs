// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/router.test.ts
//!
//! The router's paths, names and construction (ADR 0006, amendment 2026-12-12). The two entries
//! that compare the router with a framework's plugin wait for that plugin (M23, T6).

mod support;

use lugos_ag_ui::{AguiApprovals, AguiRouterOptions, AguiStart, agui_router};
use lugos_core::{ErrorCode, LugosError};
use lugos_testing::fake_model;
use serde_json::Value;
use std::sync::Arc;
use support::router::{
    FUTURE, Harness, MovableClock, Setup, agent, agent_over, approvals, desk_over, raw, send,
    text_turn,
};
use support::{Seen, Tasks, done, push, run_body, seen};

/// A router with no agent yet, whose `start` always runs "Hi".
fn options(tasks: &Tasks) -> AguiRouterOptions<String> {
    AguiRouterOptions::new(|_| done(AguiStart::new("Hi", String::new()).into()), tasks.spawn())
}

/// Serves an agent named `name`, whose model says ok once, as `route`.
fn serve_as(options: &mut AguiRouterOptions<String>, route: &str, name: &str) {
    let model = Arc::new(fake_model(text_turn(&["ok"])));
    options.agents.insert(route.to_owned(), Arc::new(agent_over(model, name, Vec::new(), None)));
}

/// given a prefix, encoded agent names, other paths and other methods, when the router receives
/// them, then each name is decoded once, an encoded slash kept as the plugin keeps it, an unknown
/// or undecodable name gets 404 Unknown agent. and anything else 404 Not found.
#[test]
fn a_name_is_read_once_from_the_path() {
    let tasks = Tasks::default();
    let mut options = options(&tasks);
    // The last two are what a lenient decoder would read in `%zz` and `%ff`.
    let agents = [
        ("x?y", "one"),
        ("a%41", "two"),
        ("a%2Fb", "three"),
        ("%zz", "four"),
        ("\u{fffd}", "five"),
    ];
    for (route, name) in agents {
        serve_as(&mut options, route, name);
    }
    "/ai".clone_into(&mut options.prefix);
    let serve = agui_router(options).expect("a router");
    let (unknown, not_found) = ("404 Unknown agent.", "404 Not found.");
    let cases = [
        ("/ai/agents/x%3Fy/runs?from=page", "POST", "200"),
        ("/ai/agents/a%2541/runs", "POST", "200"),
        ("/ai/agents/a%2Fb/runs", "POST", "200"),
        ("/ai/agents/a%252Fb/runs", "POST", "200"),
        ("/ai/agents/a%2fb/runs", "POST", unknown),
        ("/ai/agents/aA/runs", "POST", unknown),
        ("/ai/agents/%zz/runs", "POST", unknown),
        ("/ai/agents/%ff/runs", "POST", unknown),
        ("/ai/agents/a%/runs", "POST", unknown),
        ("/ai/agents/a%+1/runs", "POST", unknown),
        ("/ai/agents/a%é/runs", "POST", unknown),
        ("/ai/agents/constructor/runs", "POST", unknown),
        ("/agents/x%3Fy/runs", "POST", not_found),
        ("/aigents/x%3Fy/runs", "POST", not_found),
        ("/ai/agents/a/b/runs", "POST", not_found),
        ("/ai/agents//runs", "POST", not_found),
        ("/ai/agents/runs", "POST", not_found),
        ("/ai/agents/x%3Fy/runs", "GET", not_found),
        ("/ai/agents/x%3Fy/runs", "PUT", not_found),
        // Without approvals there is no queue.
        ("/ai/approvals", "GET", not_found),
    ];
    for (path, method, expected) in cases {
        let body = if method == "GET" { Value::Null } else { run_body("r1") };
        let answered = send(&tasks, &serve, raw(method, path, None, &body));
        let outcome = match answered.status {
            200 if answered.events.len() > 2 => "200".to_owned(),
            status => format!("{status} {}", answered.text),
        };
        assert_eq!((path, method, outcome.as_str()), (path, method, expected));
    }
}

/// given a prefix without its leading slash, or with characters a URL encodes, when a run is posted
/// below it, then the router serves it as the plugin does
#[test]
fn a_prefix_is_literal_text() {
    for (prefix, path) in
        [("ai", "/ai"), ("/é", "/%C3%A9"), ("/a b", "/a%20b"), ("/a%20b", "/a%20b")]
    {
        let tasks = Tasks::default();
        let mut options = options(&tasks);
        serve_as(&mut options, "writer", "writer");
        prefix.clone_into(&mut options.prefix);
        let serve = agui_router(options).expect("a router");
        let post = |url: String| {
            let mut request = raw("POST", "", None, &run_body("r1"));
            request.url = url;
            send(&tasks, &serve, request).status
        };
        assert_eq!(post(format!("http://lugos.test{path}/agents/writer/runs")), 200, "{prefix}");
        // A server that gives the request's target without its origin.
        assert_eq!(post(format!("{path}/agents/writer/runs?to=http://x")), 200, "{prefix}");
    }
}

/// given approvals, when the queue path is requested with another method, then the router answers
/// 404 Not found. and never asks for the actor
#[test]
fn the_queue_is_only_read() {
    let h = Harness::new(Setup::default());
    let asked = Seen::default();
    let heard = asked.clone();
    h.policy.lock().expect("unpoisoned").actor = Arc::new(move |_| {
        push(&heard, ());
        done("editor".to_owned().into())
    });
    for method in ["POST", "PUT", "DELETE"] {
        let answered = h.send(raw(method, "/approvals", None, &Value::Null));
        assert_eq!((method, answered.status, &*answered.text), (method, 404, "Not found."));
    }
    assert!(seen(&asked).is_empty());
    assert_eq!(h.send(raw("GET", "/approvals", None, &Value::Null)).text, "[]");
}

/// The error a router is refused with.
fn refused(options: AguiRouterOptions<String>) -> LugosError {
    agui_router(options).err().expect("a refused router")
}

/// Takes one hook away from the approvals.
type Remove = fn(&mut AguiApprovals);

/// given approvals missing a hook, an onRefusal that is not a function or two agents with one name,
/// when the router is built, then it throws the LugosConfigError the plugin throws
#[test]
fn a_router_that_misses_a_policy_is_never_built() {
    let tasks = Tasks::default();
    let desk = desk_over(&Arc::default(), &MovableClock::new(FUTURE));
    // `on_refusal` holds a function or nothing: anything else does not compile.
    let missing: [(&str, Remove); 3] = [
        ("actor", |hooks| hooks.actor = None),
        ("can_answer", |hooks| hooks.can_answer = None),
        ("assign", |hooks| hooks.assign = None),
    ];
    for (hook, remove) in missing {
        let mut hooks = approvals(desk.clone());
        remove(&mut hooks);
        let mut options = options(&tasks);
        options.approvals = Some(hooks);
        let error = refused(options);
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert_eq!(error.message, format!("lugos: approvals.{hook} is required."));
    }
    let mut options = options(&tasks);
    for route in ["first", "second"] {
        options.agents.insert(route.to_owned(), Arc::new(agent("twin", Vec::new(), None)));
    }
    let error = refused(options);
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert_eq!(error.message, "lugos: two agents are named 'twin'; agent names must be distinct.");
}
