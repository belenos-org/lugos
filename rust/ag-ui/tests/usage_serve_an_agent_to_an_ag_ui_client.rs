// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/serve-an-agent-to-an-ag-ui-client.test.ts
//!
//! Task: serve an agent to an AG-UI client. A web framework turns its request into an
//! `HttpRequest` and streams the `HttpResponse`; nothing else is needed.

mod support;

use futures::executor::block_on;
use lugos_ag_ui::{
    AguiHandlerOptions, AguiMessage, AguiResumed, AguiRunInput, AguiStart, AguiStartContext,
    AguiStarted, Serve, SpawnFn, agui_handler,
};
use lugos_core::Agent;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Seen, Tasks, done, header, on_a_thread, parse_frames, post, posted, push, read_text, reply,
    reply_using, respond, scripted, seen, tool,
};

/// An agent that looks a word up, then answers.
fn dictionary() -> Agent {
    let script = vec![
        reply(&["Let me look."], &[("call-1", "lookup", r#"{"word":"lugos"}"#)]),
        reply_using(&["Two entries."], &[], Some((20, 3))),
    ];
    scripted(script, vec![tool("lookup", json!({ "hits": 2 }))]).0
}

/// What a browser posts: a `RunAgentInput` with the client's own thread and run ids.
fn question() -> Value {
    json!({
        "threadId": "thread-1",
        "runId": "run-1",
        "messages": [{ "id": "m1", "role": "user", "content": "What does lugos mean?" }],
        "tools": [],
        "context": [],
    })
}

/// given an agent served by aguiHandler, when a client posts a RunAgentInput, then it reads an SSE
/// stream of one-line data frames from RUN_STARTED with the client's ids to RUN_FINISHED with the
/// answer and the run's total usage
#[test]
fn a_posted_question_streams_a_run() {
    // Under tokio this is `tokio::spawn`; a thread for each request does as well.
    let spawn: SpawnFn = Arc::new(on_a_thread);
    // `start` chooses the run's input: here the last user message.
    let start = |ctx: AguiStartContext| {
        let mut asked = ctx.body.messages.iter().rev();
        let last = asked.find(|message| message.role == "user");
        done(match last.and_then(|message| message.rest["content"].as_str()) {
            Some(text) => AguiStart::new(text, ()).into(),
            None => AguiStarted::Respond(respond(400, "No question.")),
        })
    };
    let options = AguiHandlerOptions::new(dictionary(), start, move |work| spawn(work));
    let handle: Serve = agui_handler(options);

    let response = block_on(post(&handle, &question()));

    assert_eq!(response.status, 200);
    assert_eq!(header(&response, "content-type"), Some("text/event-stream"));
    assert_eq!(header(&response, "cache-control"), Some("no-cache"));
    // Each frame is `data: `, one event's JSON text on one line, then a blank line.
    let events = parse_frames(&block_on(read_text(response.body)));
    // The AG-UI ids are the client's; the lugos run id travels in metadata only.
    let started = json!({
        "type": "RUN_STARTED",
        "threadId": "thread-1",
        "runId": "run-1",
        "protocolVersion": "1.0",
        "metadata": { "lugos": { "runId": "lugos-1" } },
    });
    assert_eq!(events[0], started);
    // Each model call's usage is a CUSTOM lugos.usage event; RUN_FINISHED carries the total.
    let usages = events.iter().filter(|event| event["type"] == "CUSTOM");
    let usages: Vec<&Value> = usages.map(|event| &event["value"]["usage"]).collect();
    assert_eq!(
        usages,
        [
            &json!({ "inputTokens": 10, "outputTokens": 5 }),
            &json!({ "inputTokens": 20, "outputTokens": 3 }),
        ]
    );
    let finished = json!({
        "type": "RUN_FINISHED",
        "threadId": "thread-1",
        "runId": "run-1",
        "outcome": { "type": "success" },
        "result": "Two entries.",
        "usage": [{ "inputTokens": 30, "outputTokens": 8 }],
        "metadata": { "lugos": { "stopReason": "end" } },
    });
    assert_eq!(events.last(), Some(&finished));
}

/// FR-AG7: given bodies that are not JSON or not a RunAgentInput, resume entries sent to a handler
/// without a resume hook, and a valid body whose start gives no input, when each is posted, then
/// each response is 400 and not an event stream, no model call is made, and start and resume are
/// never called for the invalid bodies
#[test]
fn fr_ag7_an_invalid_body_gets_400() {
    let (tasks, called) = (Tasks::default(), Seen::<&str>::default());
    let (agent, model) = scripted(Vec::new(), Vec::new());
    let starting = |name: &'static str, input: Option<&'static str>| {
        let called = called.clone();
        move |_| {
            push(&called, name);
            let mut start = AguiStart::new("", ());
            start.input = input.map(str::to_owned);
            done(start.into())
        }
    };
    let serve =
        |name, input| AguiHandlerOptions::new(agent.clone(), starting(name, input), tasks.spawn());
    let mut options = serve("start", Some("Hello"));
    let resumed = called.clone();
    options.resume = Some(Arc::new(move |_| {
        push(&resumed, "resume");
        done(AguiResumed::Respond(respond(409, "")))
    }));
    let handle = agui_handler(options);
    let with = |name: &str, value: Value| {
        let mut body = question();
        body[name] = value;
        body
    };
    let without = |name: &str| {
        let mut body = question();
        body.as_object_mut().expect("an object").remove(name);
        body
    };
    let invalid = [
        json!([question()]),         // not an object
        with("threadId", json!("")), // threadId and runId must be non-empty strings
        without("threadId"),
        without("runId"),
        without("messages"),
        with("messages", json!("Hello")),
        with("messages", json!([{ "content": "no role" }])), // every message needs a string role
        with("resume", json!([{ "status": "resolved" }])),   // an entry names its interrupt
        with("resume", json!([{ "interruptId": "request-1", "status": "done" }])),
    ];
    let mut responses: Vec<_> =
        invalid.iter().map(|body| tasks.block_on(post(&handle, body))).collect();
    let mut not_json = posted(&question());
    not_json.body = br#"{"threadId": "thread-1","#.to_vec();
    responses.push(tasks.block_on(handle(not_json, Default::default())));
    // A handler that does not resume runs refuses resume entries.
    let no_resume = agui_handler(serve("start", Some("Hello")));
    let entries = json!([{ "interruptId": "request-1", "status": "resolved" }]);
    responses.push(tasks.block_on(post(&no_resume, &with("resume", entries))));
    // A valid body, but start gives the run no input.
    let no_input = agui_handler(serve("start without input", None));
    responses.push(tasks.block_on(post(&no_input, &question())));

    for response in responses {
        assert_eq!(response.status, 400);
        assert_ne!(header(&response, "content-type"), Some("text/event-stream"));
    }
    assert_eq!(seen(&called), ["start without input"]);
    assert!(model.requests().is_empty());
}

/// given a body with an empty resume list and keys lugos does not know, when it is posted, then it
/// starts a new run and start sees the whole body
#[test]
fn start_sees_the_whole_body() {
    let (tasks, bodies) = (Tasks::default(), Seen::<(AguiRunInput, bool)>::default());
    let seeing = bodies.clone();
    let start = move |ctx: AguiStartContext| {
        push(&seeing, (ctx.body.as_ref().clone(), ctx.resuming));
        done(AguiStart::new("What does lugos mean?", ()).into())
    };
    let handle = agui_handler(AguiHandlerOptions::new(dictionary(), start, tasks.spawn()));
    let mut body = question();
    (body["resume"], body["forwardedProps"]) = (json!([]), json!({ "tab": 2 }));

    let response = tasks.block_on(post(&handle, &body));

    assert_eq!(response.status, 200);
    let [(input, resuming)] = &seen(&bodies)[..] else { panic!("start was not called once") };
    assert!(!resuming);
    assert_eq!(json!(input), body);
    // The checked body types the fields lugos checked; the rest stays JSON.
    let messages: &Vec<AguiMessage> = &input.messages;
    assert_eq!(messages[0].role, "user");
    assert_eq!(input.rest["forwardedProps"], json!({ "tab": 2 }));
}
