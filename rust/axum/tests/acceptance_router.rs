// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/router.test.ts
//!
//! The router of `lugos-ag-ui` judged against the axum router (ADR 0029, section 6): the two entries
//! of the reference that compare its router with its plugin, each server over its own desk and
//! scripted agents. The file's other entries need no plugin and are ported in `rust/ag-ui/tests`.

mod support;

use axum::body::Body;
use lugos_ag_ui::{AguiRouterOptions, agui_router};
use lugos_axum::lugos_router;
use lugos_core::{AbortSignal, Effect, HttpRequest};
use lugos_hitl::memory_approval_store;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use support::{
    APPROVED, Answer, Log, Queue, Tasks, agent, approvals, calls, json, options, read, request,
    resume_body, run_body, says, seen, send, text, tool,
};

const RUNS: &str = "/agents/writer/runs";

/// Sends a method, a path and a body as an actor.
type Send = Box<dyn Fn(&str, &str, &str, Option<&str>) -> Answer>;

/// The options of a fresh application: `writer`, whose `publish` the editor approves.
fn served(tasks: &Tasks, log: &Log) -> AguiRouterOptions {
    let mut served = options(tasks, &Queue::default());
    let script = vec![calls("publish", "{}"), says("Done.")];
    let writer = agent("writer", script, vec![tool("publish", Effect::Write, log)]);
    served.agents.insert("writer".to_owned(), Arc::new(writer));
    let consents = Arc::new(AtomicBool::new(true));
    served.approvals = Some(approvals(&Arc::new(memory_approval_store()), &consents));
    served
}

fn headers_of(actor: Option<&str>) -> Vec<(&str, &str)> {
    [("content-type", "application/json")]
        .into_iter()
        .chain(actor.map(|actor| ("x-actor", actor)))
        .collect()
}

/// Serves through an axum application.
fn plugin(log: &Log) -> Send {
    let tasks = Tasks::default();
    let app = lugos_router(served(&tasks, log)).expect("a router");
    Box::new(move |method, path, body, actor| {
        send(&tasks, &app, request(method, path, &headers_of(actor), body))
    })
}

/// Serves through `agui_router` alone.
fn router(log: &Log) -> Send {
    let tasks = Tasks::default();
    let serve = agui_router(served(&tasks, log)).expect("a router");
    Box::new(move |method, path, body, actor| {
        let headers = headers_of(actor).into_iter();
        let sent = HttpRequest {
            method: method.to_owned(),
            url: format!("http://lugos.test{path}"),
            headers: headers.map(|(name, value)| (name.to_owned(), value.to_owned())).collect(),
            body: body.as_bytes().to_vec(),
        };
        let response = tasks.block_on(serve(sent, AbortSignal::default()));
        let content_type = response.headers.iter().find(|(name, _)| name == "content-type");
        let content_type = content_type.map(|(_, value)| value.clone());
        let body = axum::body::to_bytes(Body::from_stream(response.body), usize::MAX);
        let text = String::from_utf8(tasks.block_on(body).expect("a body").to_vec());
        Answer { status: response.status, content_type, text: text.expect("UTF-8") }
    })
}

/// An approval's whole life, refusals included: the answers, in order.
fn exchange(send: &Send) -> Vec<Answer> {
    let (author, editor) = (Some("author"), Some("editor"));
    let mut answers = vec![
        send("POST", "/agents/ghost/runs", &run_body("r0"), author),
        send("POST", RUNS, r#"{"messages":"not AG-UI"}"#, author),
        send("POST", RUNS, &run_body("r1"), author),
        send("GET", "/approvals", "", None),
        send("GET", "/approvals", "", editor),
    ];
    let queue = &answers[4];
    assert_eq!(queue.status, 200, "{queue:?}");
    let asked = text(&json(&queue.text)[0]["requestId"]);
    let entry = |id: &str, payload: &str| resume_body("r2", id, payload);
    answers.extend([
        send("POST", RUNS, &entry(&asked, APPROVED), None),
        send("POST", RUNS, &entry("unknown", APPROVED), editor),
        send("POST", RUNS, &entry(&asked, r#"{"answer":"maybe"}"#), editor),
        send("POST", RUNS, &entry(&asked, APPROVED), author),
        send("POST", RUNS, &entry(&asked, APPROVED), editor),
        send("POST", RUNS, &entry(&asked, APPROVED), editor),
    ]);
    answers
}

/// given the same runs, resumes, refusals and queue reads sent to the Elysia plugin and to the
/// router, when each answers, then the statuses, content types and bodies are equal and the
/// approved tool runs once
#[test]
fn the_router_and_the_plugin_answer_alike() {
    let (expected_log, log) = (Log::default(), Log::default());
    let expected = exchange(&plugin(&expected_log));

    let answers = exchange(&router(&log));

    assert_eq!(answers, expected);
    let statuses: Vec<u16> = answers.iter().map(|answer| answer.status).collect();
    assert_eq!(statuses, [404, 400, 200, 401, 200, 401, 404, 400, 403, 200, 409]);
    assert_eq!(seen(&log.ended), seen(&expected_log.ended));
    assert_eq!(seen(&log.ended), ["publish"]);
}

/// The code of a source file: its lines without comments.
fn code_of(path: &str) -> String {
    let source = read(path);
    source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The modules a file declares with `mod`.
fn modules_of(code: &str) -> Vec<String> {
    let words = code.lines().filter_map(|line| line.trim().strip_suffix(';'));
    let declared = words.filter_map(|line| line.rsplit_once("mod "));
    let declared = declared.filter(|(before, _)| before.is_empty() || before.starts_with("pub"));
    declared.map(|(_, name)| name.to_owned()).collect()
}

/// given the router entry point, when its modules are followed through their imports, then none
/// imports elysia
///
/// Here the entry point is `lib.rs` of `lugos-ag-ui` and the framework is axum.
#[test]
fn the_router_imports_no_framework() {
    let mut left = vec![("rust/ag-ui/src".to_owned(), "lib.rs".to_owned())];
    let (mut seen, mut crates) = (0, BTreeSet::new());
    while let Some((folder, file)) = left.pop() {
        let code = code_of(&format!("{folder}/{file}"));
        assert!(!code.contains("axum"), "{folder}/{file} names axum");
        seen += 1;
        let modules = modules_of(&code);
        for used in code.split_inclusive('\n').filter_map(|line| line.split_once("use ")) {
            let (before, path) = used;
            let name = path.split([':', ';', ' ']).next().unwrap_or_default().to_owned();
            let own =
                ["crate", "super", "self", "std"].contains(&&*name) || modules.contains(&name);
            if (before.trim().is_empty() || before.trim().starts_with("pub")) && !own {
                crates.insert(name);
            }
        }
        for module in modules {
            let folder = if file == "lib.rs" || file == "mod.rs" {
                folder.clone()
            } else {
                format!("{folder}/{}", file.trim_end_matches(".rs"))
            };
            let nested = format!("{}/../../{folder}/{module}/mod.rs", env!("CARGO_MANIFEST_DIR"));
            left.push(if std::path::Path::new(&nested).exists() {
                (format!("{folder}/{module}"), "mod.rs".to_owned())
            } else {
                (folder, format!("{module}.rs"))
            });
        }
    }
    assert!(seen > 2);
    let allowed = ["futures", "lugos_core", "lugos_hitl", "serde", "serde_json"];
    assert_eq!(crates, allowed.map(str::to_owned).into());
    let manifest = read("rust/ag-ui/Cargo.toml");
    assert!(!manifest.contains("axum"), "the manifest names axum");
}
