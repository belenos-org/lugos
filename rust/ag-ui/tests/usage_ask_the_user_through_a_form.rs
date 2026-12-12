// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/ask-the-user-through-a-form.test.ts
//!
//! Task: let the model ask the user a question through a form (an elicitation, `ask_tool` of
//! `lugos-hitl`), and take the answer through a resume. The interrupt has `reason: 'elicitation'`;
//! its asker answers with MCP's `ElicitResult`: `{ action: 'accept', content }`,
//! `{ action: 'decline' }` or `{ action: 'cancel' }`.

mod support;

use lugos_ag_ui::{AguiRouterOptions, AguiStart, Serve, agui_router};
use lugos_core::{Agent, AgentOptions, Budget, define_agent};
use lugos_hitl::{AskToolOptions, ask_tool, memory_approval_store};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::Arc;
use support::router::{
    Answered, MovableClock, approvals, desk_over, raw, resolved, resume_request, run_request, send,
};
use support::{Seen, Tasks, done, push, reply, seen};

/// The MCP form the model asks with: a required title and a required number of copies.
fn form() -> Value {
    json!({
        "type": "object",
        "properties": {
            "title": { "type": "string", "minLength": 1 },
            "copies": { "type": "integer", "minimum": 1 },
        },
        "required": ["title", "copies"],
    })
}

const QUESTION: &str = "Which book, and how many copies?";

/// A bookshop whose model asks which book to order, then thanks the user.
struct Bookshop {
    tasks: Tasks,
    serve: Serve,
    consulted: Seen<String>,
}

fn assistant() -> Agent {
    let ask = json!({ "message": QUESTION, "requestedSchema": form() }).to_string();
    let script = vec![reply(&[], &[("call-ask", "ask", &ask)]), reply(&["Thank you."], &[])];
    let mut options = AgentOptions::default();
    options.name = "writer".to_owned();
    options.tools = vec![ask_tool(AskToolOptions::default())];
    define_agent(Arc::new(fake_model(script)), Budget::new(4), options).expect("an agent")
}

fn bookshop() -> Bookshop {
    let (tasks, consulted) = (Tasks::default(), Seen::default());
    let start = |_| done(AguiStart::new("I want to order a book.", ()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(assistant()));
    // Tool approvals go to the editor; a question goes to its asker, whatever `assign` gives.
    let desk = desk_over(&Arc::new(memory_approval_store()), &MovableClock::new(0));
    let mut hooks = approvals(desk);
    // The application's policy, asked only once every check of the answer has passed.
    let asked = consulted.clone();
    hooks.can_answer = Some(Arc::new(move |actor, _, _| {
        push(&asked, actor);
        done(true)
    }));
    options.approvals = Some(hooks);
    Bookshop { serve: agui_router(options).expect("a router"), tasks, consulted }
}

impl Bookshop {
    /// Alice starts a run, which asks its question; the interrupt's id.
    fn asked(&self) -> String {
        let run = send(&self.tasks, &self.serve, run_request("alice", "r1"));
        let [listed] = &run.last()["outcome"]["interrupts"].as_array().expect("interrupts")[..]
        else {
            panic!("not one question");
        };
        assert_eq!(
            (&listed["reason"], &listed["message"]),
            (&json!("elicitation"), &json!(QUESTION))
        );
        run.interrupts().remove(0)
    }

    fn answer(&self, user: &str, entry: Value) -> Answered {
        send(&self.tasks, &self.serve, resume_request("writer", Some(user), "r2", &[entry]))
    }
}

/// Builds the resume entry of an interrupt id.
type Entry = fn(&str) -> Value;

/// The tool result the model received after an answer.
fn tool_result(answered: &Answered) -> Value {
    let result = answered.events.iter().find(|event| event["type"] == "TOOL_CALL_RESULT");
    let content = result.and_then(|result| result["content"].as_str()).expect("a tool result");
    serde_json::from_str(content).expect("JSON")
}

/// given an agent with askTool, when alice’s run asks a question and alice accepts, declines or
/// cancels, then the interrupt is for alice alone, others get 403, bad content and non-ElicitResult
/// answers get 400 before canAnswer, and the model gets the content or a denied result
#[test]
fn the_asker_answers_the_form() {
    let shop = bookshop();
    let id = shop.asked();
    let queue =
        send(&shop.tasks, &shop.serve, raw("GET", "/approvals", Some("alice"), &Value::Null));
    let queue: Value = serde_json::from_str(&queue.text).expect("a queue");
    // The question is assigned to its asker, not to assign's editor.
    assert_eq!(queue.as_array().map(Vec::len), Some(1));
    assert_eq!(queue[0]["requestId"], id.as_str());
    assert_eq!(
        (&queue[0]["assignees"], &queue[0]["status"]),
        (&json!(["alice"]), &json!("pending"))
    );

    let accept = |content: Value| resolved(&id, json!({ "action": "accept", "content": content }));
    let content = json!({ "title": "Dune", "copies": 2 });
    // Only the asker may answer, even when can_answer would consent.
    assert_eq!(shop.answer("editor", accept(content.clone())).status, 403);
    // The content is checked against the form: `copies` must be an integer.
    let wrong = accept(json!({ "title": "Dune", "copies": "2" }));
    assert_eq!(shop.answer("alice", wrong).status, 400);
    // The answer is MCP's ElicitResult and nothing else: a decline with content, an accept without
    // any, another action, the bare content, a tool approval's payload or no object get 400.
    for payload in [
        json!({ "action": "decline", "content": content }),
        json!({ "action": "accept" }),
        json!({ "action": "ignore" }),
        content.clone(),
        json!({ "answer": "approved" }),
        json!("accept"),
    ] {
        assert_eq!(shop.answer("alice", resolved(&id, payload.clone())).status, 400, "{payload}");
    }
    assert!(seen(&shop.consulted).is_empty()); // all refused before the policy is asked

    let answered = shop.answer("alice", accept(content.clone()));

    assert_eq!(tool_result(&answered), json!({ "action": "accept", "content": content }));
    assert!(answered.succeeded());

    // The user may also decline the question, cancel it, or cancel the whole interrupt: the run
    // goes on and the model receives a denied result.
    let answers: [(Entry, &str); 3] = [
        (|id| resolved(id, json!({ "action": "decline" })), "declined"),
        (|id| resolved(id, json!({ "action": "cancel" })), "cancelled"),
        (|id| json!({ "interruptId": id, "status": "cancelled" }), "cancelled"),
    ];
    for (entry, message) in answers {
        let other = bookshop();
        let reply = other.answer("alice", entry(&other.asked()));
        assert_eq!(tool_result(&reply), json!({ "code": "denied", "message": message }));
        assert!(reply.succeeded());
    }
}
