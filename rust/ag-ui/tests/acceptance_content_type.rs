// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/content-type.test.ts
//!
//! A run is posted as `application/json` (ADR 0006, amendment 2026-12-12): a page on another site
//! cannot start or resume a run with the user's cookies unless a CORS preflight allows it.

mod support;

use futures::{FutureExt, future, stream, stream::StreamExt};
use lugos_ag_ui::{AguiHandlerOptions, AguiResumed, AguiStart, Serve, agui_handler};
use lugos_core::HttpResponse;
use std::sync::Arc;
use support::{
    Seen, Tasks, header, posted, push, read_text, reply, resume_body, run_body, scripted, seen,
};

/// A handler that records each hook it calls, over an agent answering `ok`.
fn served(tasks: &Tasks) -> (Serve, Seen<&'static str>) {
    let hooks = Seen::default();
    let (started, resumed) = (hooks.clone(), hooks.clone());
    let start = move |_| {
        push(&started, "start");
        future::ready(Ok(AguiStart::new("Hi", ()).into())).boxed()
    };
    let (agent, _) = scripted(vec![reply(&["ok"], &[])], Vec::new());
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    options.resume = Some(Arc::new(move |_| {
        push(&resumed, "resume");
        let body = stream::empty().boxed();
        let response = HttpResponse { status: 204, headers: Vec::new(), body };
        future::ready(Ok(AguiResumed::Respond(response))).boxed()
    }));
    (agui_handler(options), hooks)
}

/// given a new run or a resume posted with no content type, a type a browser sends without a
/// preflight, a longer or suffixed type or a list of types, when the handler receives it, then 415
/// with a fixed text, the body unread and no hook called
#[test]
fn any_other_content_type_gets_415() {
    let types = [
        None,
        Some(""),
        Some("text/plain"),
        Some("text/plain;charset=UTF-8"),
        Some("text/plain; application/json"),
        Some("application/x-www-form-urlencoded"),
        Some("multipart/form-data; boundary=x"),
        Some("application/jsonp"),
        Some("application/ld+json"),
        Some("text/plain, application/json"),
        Some("application/json, text/plain"),
    ];
    for sent in types {
        for body in [run_body("run-1"), resume_body("run-1", &["request-1"])] {
            let (tasks, mut request) = (Tasks::default(), posted(&body));
            let (serve, hooks) = served(&tasks);
            let sent = sent.map(|sent| ("content-type".to_owned(), sent.to_owned()));
            request.headers = sent.clone().into_iter().collect();
            // A body that is no JSON gets the same answer: it was not read.
            let mut unread = request.clone();
            unread.body = b"{".to_vec();
            for request in [request, unread] {
                let response = tasks.block_on(serve(request, Default::default()));
                assert_eq!(response.status, 415, "{sent:?}");
                assert_eq!(header(&response, "content-type"), Some("text/plain; charset=utf-8"));
                let text = tasks.block_on(read_text(response.body));
                assert_eq!(text, "The content type must be application/json.");
                assert!(seen(&hooks).is_empty());
            }
        }
    }
}

/// given application/json in any case, with or without parameters, when the handler receives it,
/// then the run starts
#[test]
fn application_json_starts_the_run() {
    let types =
        ["application/json", "application/json; charset=utf-8", "Application/JSON ;charset=utf-8"];
    for sent in types {
        let (tasks, mut request) = (Tasks::default(), posted(&run_body("run-1")));
        let (serve, hooks) = served(&tasks);
        request.headers = vec![("Content-Type".to_owned(), sent.to_owned())];
        let response = tasks.block_on(serve(request, Default::default()));
        assert_eq!(response.status, 200, "{sent}");
        assert!(tasks.block_on(read_text(response.body)).contains("RUN_FINISHED"));
        assert_eq!(seen(&hooks), ["start"]);
    }
}
