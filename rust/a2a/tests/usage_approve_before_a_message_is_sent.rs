// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/approve-before-a-message-is-sent.test.ts
//!
//! Task: have a person approve each message before it leaves for the remote agent. lugos sets no
//! approval policy: `needs_approval` is yours. With it, the model's tool call interrupts the run
//! before anything is sent; approved, the message goes out. `effect` declares what the remote agent
//! does when you know better than the default, `external`.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aOptions, NeedsApproval, connect_a2a};
use lugos_core::{
    Agent, ApprovalAnswer, Approvals, BoxError, Effect, HttpRequest, HttpResponse, HttpTransport,
    RunOptions, StopReason, Tool, ToolContext,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{call_turn, respond_json, run, scripted_agent, text_turn};

/// A remote agent that books whatever it is sent, and the texts it received.
#[derive(Default)]
struct HotelAgent {
    booked: Mutex<Vec<String>>,
}

impl HotelAgent {
    fn booked(&self) -> Vec<String> {
        self.booked.lock().expect("unpoisoned").clone()
    }

    fn answer(&self, request: &HttpRequest) -> HttpResponse {
        if request.method == "GET" {
            let card = json!({
                "name": "hotels",
                "supportedInterfaces": [
                    { "url": "http://hotels.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
                ],
            });
            return respond_json(200, &card);
        }
        let envelope: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        let parts = envelope["params"]["message"]["parts"].as_array().cloned().unwrap_or_default();
        let text: String =
            parts.iter().map(|part| part["text"].as_str().unwrap_or_default()).collect();
        self.booked.lock().expect("unpoisoned").push(text);
        let task = json!({
            "id": "task-1",
            "contextId": "trip-1",
            "status": { "state": "TASK_STATE_COMPLETED" },
            "artifacts": [{ "artifactId": "b", "parts": [{ "text": "Booked." }] }],
        });
        respond_json(
            200,
            &json!({ "jsonrpc": "2.0", "id": envelope["id"], "result": { "task": task } }),
        )
    }
}

impl HttpTransport for HotelAgent {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        future::ready(Ok(self.answer(&request))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// An assistant whose model sends `message` to the hotels tool once, then answers.
fn travel(tool: &Arc<dyn Tool>, message: &str) -> Agent {
    let script = vec![call_turn("hotels", json!(message)), text_turn("Done.")];
    scripted_agent(vec![tool.clone()], script).agent
}

/// Your policy: a message that books spends money, so a person approves it first.
fn books(input: &Value, _ctx: &ToolContext) -> bool {
    match input.get("message") {
        Some(message) => message.as_str().is_some_and(|text| text.starts_with("Book")),
        None => true,
    }
}

/// given a tool connected with your needsApproval policy, when the model asks a question and then
/// books, then the question goes out at once, the booking waits for approval with nothing sent, and
/// once approved it goes out; with effect: read the approval request declares read
#[test]
fn needs_approval() {
    let remote = Arc::new(HotelAgent::default());
    let mut options: A2aOptions = A2aOptions::new("http://hotels.test", remote.clone());
    let policy: NeedsApproval<()> = Arc::new(books); // `|_, _| true` would ask before every message
    options.needs_approval = Some(policy);
    let connection = block_on(connect_a2a(options)).expect("connected");
    let tool = connection.tool;
    assert_eq!(tool.effect(), Effect::External);

    // A question: the policy lets it through, and it is sent at once.
    let asked = run(&travel(&tool, "Which rooms are free in Lyon?"), "Rooms in Lyon?");
    assert_eq!(asked.stop_reason, Some(StopReason::End));
    assert_eq!(remote.booked(), ["Which rooms are free in Lyon?"]);

    // A booking: the run waits for a person, and nothing is sent.
    let agent = travel(&tool, "Book a room in Lyon.");
    let waiting = run(&agent, "Book me a room in Lyon.");
    assert_eq!(waiting.stop_reason, Some(StopReason::Interrupted));
    let state = waiting.state.expect("an interrupted run carries its state");
    let approval = &state.approvals[0];
    assert_eq!(approval.call.as_ref().map(|call| call.name.as_str()), Some("hotels"));
    assert_eq!(approval.effect, Some(Effect::External));
    assert_eq!(approval.elicitation, None); // an approval, not a question
    assert_eq!(remote.booked().len(), 1);

    // Approved: the message goes out.
    let answer = ApprovalAnswer::Approved { input: None, content: None };
    let approvals: Approvals = [(approval.request_id.clone(), answer)].into_iter().collect();
    let handle = agent.resume(&state, approvals, RunOptions::default()).expect("resumes");
    let done = block_on(handle.result());
    assert_eq!(done.stop_reason, Some(StopReason::End));
    assert_eq!(remote.booked(), ["Which rooms are free in Lyon?", "Book a room in Lyon."]);

    // A remote agent you know only reads: say so with effect, which the request carries.
    let mut options: A2aOptions = A2aOptions::new("http://hotels.test", remote.clone());
    options.effect = Effect::Read;
    options.needs_approval = Some(Arc::new(|_, _| true));
    let lookup = block_on(connect_a2a(options)).expect("connected");
    assert_eq!(lookup.tool.effect(), Effect::Read);
    let reading = run(&travel(&lookup.tool, "Book a room in Lyon."), "Lyon?");
    let effects: Vec<Option<Effect>> = reading
        .state
        .map(|state| state.approvals.iter().map(|request| request.effect).collect())
        .unwrap_or_default();
    assert_eq!(effects, [Some(Effect::Read)]);
}
