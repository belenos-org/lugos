// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The handler's edges that only Rust has, or that no reference test states: a request of two
//! content types, a body that is not UTF-8, an interrupt that nobody records, and work that
//! panics or that the caller's `spawn` drops.

mod support;

use lugos_ag_ui::{AguiHandlerOptions, AguiStart, agui_handler};
use serde_json::json;
use std::sync::Arc;
use support::{
    Tasks, count, done, post, posted, publish, read_text, reply, run_body, scripted, serve_once,
    start,
};

/// Two headers of one name read as one list: no such list is `application/json`.
#[test]
fn two_content_types_get_415() {
    let (tasks, mut request) = (Tasks::default(), posted(&run_body("r1")));
    request.headers.push(("Content-Type".to_owned(), "text/plain".to_owned()));
    let agent = scripted(Vec::new(), Vec::new()).0;
    let serve = agui_handler(AguiHandlerOptions::new(agent, start, tasks.spawn()));
    assert_eq!(tasks.block_on(serve(request, Default::default())).status, 415);
}

/// A body is read strictly: invalid UTF-8, a byte-order mark, half a surrogate pair, a `null`
/// resume, a resume status that is not a string and a nesting deeper than the reader's limit are
/// invalid, and no hook sees them.
#[test]
fn a_body_is_read_strictly() {
    let mut not_text = run_body("r1").to_string().into_bytes();
    not_text.extend(b"\xff");
    let mut no_resume = run_body("r1");
    no_resume["resume"] = json!(null);
    let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
    let deep = run_body("r1").to_string().replace("\"state\":{}", &format!("\"state\":{deep}"));
    let marked = format!("\u{feff}{}", run_body("r1"));
    let half = run_body("r1").to_string().replace("\"r1\"", "\"\\ud800\"");
    assert!(half.contains("\\ud800"));
    let mut keyed = run_body("r1");
    keyed["resume"] = json!([{
        "interruptId": "q1", "status": { "resolved": null }, "payload": { "answer": "approved" },
    }]);
    let texts = [marked, half, no_resume.to_string(), keyed.to_string(), deep];
    for body in texts.map(String::into_bytes).into_iter().chain([not_text]) {
        let tasks = Tasks::default();
        let agent = scripted(Vec::new(), Vec::new()).0;
        let start = |_| panic!("the body is invalid");
        let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
        options.resume = Some(Arc::new(|_| panic!("the body is invalid")));
        let serve = agui_handler(options);
        let mut request = posted(&run_body("r1"));
        request.body = body;
        assert_eq!(tasks.block_on(serve(request, Default::default())).status, 400);
    }
}

/// An interrupt that nobody records ends the run with an error: it must not look resumable.
#[test]
fn an_unrecorded_interrupt_is_an_error() {
    let script = vec![reply(&[], &[("call-publish", "publish", "{}")])];
    let client = serve_once(scripted(script, vec![publish()]).0);
    assert_eq!(client.last()["code"], "interrupt_not_recorded");
    assert_eq!(count(&client.events, "ACTIVITY_SNAPSHOT"), 0);
}

/// Work that the caller's `spawn` drops, or that panics before its response, answers 500; a panic
/// once the run streams closes the body with no terminal event.
#[test]
fn work_that_never_answers_gives_500() {
    let agent = || scripted(vec![reply(&["Hi."], &[])], Vec::new()).0;
    let dropping = agui_handler(AguiHandlerOptions::new(agent(), start, drop));
    let response = futures::executor::block_on(post(&dropping, &run_body("r1")));
    assert_eq!(response.status, 500);

    let panicking = |_| panic!("a bug in the hook");
    let options = AguiHandlerOptions::<()>::new(agent(), panicking, support::on_a_thread);
    let response = futures::executor::block_on(post(&agui_handler(options), &run_body("r1")));
    assert_eq!(response.status, 500);
    let text = futures::executor::block_on(read_text(response.body));
    assert_eq!(text, "The run could not start.");

    let start = |_| done(AguiStart::new("Question", ()).into());
    let mut options = AguiHandlerOptions::new(agent(), start, support::on_a_thread);
    options.activities = Some(Arc::new(|event| match json!(event)["type"].as_str() {
        Some("text.delta") => panic!("a bug in the activities"),
        _ => None,
    }));
    let response = futures::executor::block_on(post(&agui_handler(options), &run_body("r1")));
    let text = futures::executor::block_on(read_text(response.body));
    assert!(text.contains("RUN_STARTED") && !text.contains("RUN_FINISHED"), "{text}");
}
