// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG11: the reference's router, replayed through Rust (ADR 0024, section 7; ADR 0029, section
//! 7). `conformance/fixtures/ag-ui/router.json` holds the exchanges of its plugin: the agents
//! `writer` and `rival` (`publish` and `archive`, which need approval, and `ask`), a memory desk at
//! 2200-01-01, the `x-actor` header as the actor, the editor alone allowed to answer and each run
//! given the next scripted model. `runs/approval/` holds a run the reference interrupted, the
//! request that resumes it and the same request refused. Frames and JSON are compared as canonical
//! JSON (divergence D-9).

mod support;

use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext, agui_router};
use lugos_core::{HttpRequest, ModelPort};
use lugos_hitl::{MemoryApprovalStore, memory_approval_store};
use lugos_testing::{canonical, fake_model};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::router::{
    Answered, FUTURE, Log, MovableClock, ORIGIN, Queue, agent, approval_tool, approvals, desk_over,
    logged_ask, rule, send, text,
};
use support::{Script, Tasks, done, parse_frames, read_json, seen};

/// The request an exchange recorded.
fn request_of(sent: &Value) -> HttpRequest {
    HttpRequest {
        method: text(&sent["method"]),
        url: format!("{ORIGIN}{}", text(&sent["path"])),
        headers: serde_json::from_value(sent["headers"].clone()).expect("headers"),
        body: text(&sent["body"]).into_bytes(),
    }
}

/// An answer as it is compared: frames and JSON as canonical JSON, text as is.
fn comparable(status: &Value, content_type: Option<&str>, body: &str) -> Value {
    let body = match content_type {
        Some("text/event-stream") => parse_frames(body).iter().map(canonical).collect(),
        Some(json) if json.starts_with("application/json") => {
            json!(canonical(&serde_json::from_str(body).expect("JSON")))
        }
        _ => json!(body),
    };
    json!([status, content_type, body])
}

fn found(answered: &Answered) -> Value {
    comparable(&json!(answered.status), answered.content_type.as_deref(), &answered.text)
}

fn recorded(response: &Value) -> Value {
    comparable(&response["status"], response["contentType"].as_str(), &text(&response["body"]))
}

fn script_of(script: &Value) -> Script {
    serde_json::from_value(script.clone()).expect("a script")
}

/// The options of a router over `store` as the fixtures' `setup` describes it.
fn options_of(
    tasks: &Tasks,
    queue: &Queue,
    store: &Arc<MemoryApprovalStore>,
    consents: Arc<AtomicBool>,
) -> AguiRouterOptions<String> {
    let models = queue.clone();
    let start = move |ctx: AguiStartContext| {
        let marker = if ctx.resuming { "resumed" } else { "run" };
        let mut start = AguiStart::new("Publish.", marker.to_owned());
        start.model = models.lock().expect("unpoisoned").pop_front();
        done(start.into())
    };
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    let mut hooks = approvals(desk_over(store, &MovableClock::new(FUTURE)));
    hooks.can_answer =
        Some(rule(move |actor, _, _| consents.load(Ordering::SeqCst) && actor == "editor"));
    options.approvals = Some(hooks);
    options
}

fn model(script: &Value) -> Arc<dyn ModelPort> {
    Arc::new(fake_model(script_of(script)))
}

/// FR-PLG11: given the router exchanges recorded from the reference's plugin (a run, interrupts,
/// the approval queue, refusals 400, 403, 404 and 409, an elicitation answered by another actor, a
/// policy that does not consent, an accepted resume and an unknown agent), when Rust's router
/// answers the same requests in order, then each status, content type and body equals the
/// reference's, frames and JSON compared as canonical JSON
#[test]
fn every_recorded_exchange_gets_the_reference_s_answer() {
    let fixture = read_json("fixtures/ag-ui/router.json");
    let (tasks, queue, log) = (Tasks::default(), Queue::default(), Log::default());
    let consents = Arc::new(AtomicBool::new(true));
    let store = Arc::new(memory_approval_store());
    let mut options = options_of(&tasks, &queue, &store, consents.clone());
    for name in ["writer", "rival"] {
        let tools =
            vec![approval_tool("publish", &log), approval_tool("archive", &log), logged_ask(&log)];
        options.agents.insert(name.to_owned(), Arc::new(agent(name, tools, None)));
    }
    let serve = agui_router(options).expect("a router");
    let exchanges = fixture["exchanges"].as_array().expect("exchanges");
    assert!(exchanges.len() > 10, "{}", exchanges.len());
    for exchange in exchanges {
        if exchange["script"].is_array() {
            queue.lock().expect("unpoisoned").push_back(model(&exchange["script"]));
        }
        // A Rust policy consents with a `bool`: what is not `true` in the reference is `false`.
        consents.store(exchange["policy"].is_null(), Ordering::SeqCst);
        let answered = send(&tasks, &serve, request_of(&exchange["request"]));
        assert_eq!(found(&answered), recorded(&exchange["response"]), "{}", exchange["name"]);
    }
}

/// Serves `request` on a router over the approvals the reference stored: the answer, the store
/// after it and what the tool ran, in their fixture forms.
fn resumed(request: &Value) -> (Value, Value, Value) {
    let setup = read_json("fixtures/ag-ui/runs/approval/setup.json");
    let stored = read_json("fixtures/ag-ui/runs/approval/approvals.json");
    let stored = MemoryApprovalStore::from_json(serde_json::from_value(stored).expect("a store"));
    let (tasks, log, store) = (Tasks::default(), Log::default(), Arc::new(stored));
    let queue: Queue = Arc::new(Mutex::new([model(&setup["script"])].into()));
    let mut options = options_of(&tasks, &queue, &store, Arc::new(AtomicBool::new(true)));
    let writer = agent("writer", vec![approval_tool("publish", &log)], None);
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    let serve = agui_router(options).expect("a router");
    let answered = send(&tasks, &serve, request_of(request));
    tasks.settle();
    (found(&answered), json!(store.to_json()), json!(seen(&log.ran)))
}

/// FR-PLG11: given the approval the reference's router recorded and the request that resumes it,
/// when Rust's router serves that request, then the frames, the approval store after it and the
/// tool's run equal the reference's
#[test]
fn the_reference_s_interrupted_run_resumes_to_its_events() {
    let expected = read_json("fixtures/ag-ui/runs/approval/expected.json");
    let request = read_json("fixtures/ag-ui/runs/approval/request.json");
    let (answered, store, ran) = resumed(&request);
    assert_eq!(answered, recorded(&expected["response"]));
    assert_eq!(store, expected["approvals"]);
    assert_eq!(ran, expected["ran"]);
}

/// FR-PLG11: given the same approval and a resume by an actor the policy refuses, when Rust's
/// router serves it, then the status and body are the reference's, the store is unchanged and
/// nothing runs
#[test]
fn a_refused_resume_writes_and_runs_nothing() {
    let refused = read_json("fixtures/ag-ui/runs/approval/refused.json");
    let (answered, store, ran) = resumed(&refused["request"]);
    assert_eq!(answered, recorded(&refused["response"]));
    assert_eq!(store, read_json("fixtures/ag-ui/runs/approval/approvals.json"));
    assert_eq!(store, refused["approvals"]);
    assert_eq!(ran, json!([]));
}
