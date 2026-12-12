// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/ask-the-user-to-fill-a-form.test.ts
//!
//! Task: let a tool ask the user for a form. The page renders the form from the interrupt, and
//! its answer comes back as a resume.

mod support;

use lugos_ag_ui::{AguiHandlerOptions, AguiRequestContext, AguiResume, AguiStart, agui_handler};
use lugos_core::{
    ApprovalAnswer, Approvals, DenialAction, Effect, Elicitation, ToolContext, ToolElicitation,
    ToolOutput,
};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{
    EXPIRES_AT, Heard, Seen, Tasks, TestTool, client_run, done, paused, push, recording, reply,
    run_body, scripted, seen,
};

fn contact_form() -> Value {
    json!({
        "type": "object",
        "properties": {
            "email": { "type": "string", "format": "email", "title": "Email" },
            "topic": { "type": "string", "enum": ["billing", "access"] },
        },
        "required": ["email", "topic"],
    })
}

/// Asks the user for a reply address, keeping the ticket it is about as server state; run again
/// with the answer, it returns what the user gave.
fn ask_contact(carried: &Seen<Value>) -> TestTool {
    let carried = carried.clone();
    TestTool::new("ask_contact", Effect::Read, move |ctx: ToolContext| {
        let Some(answer) = ctx.answer else {
            let question = json!({
                "message": "Which address should we reply to?",
                "requestedSchema": contact_form(),
            });
            let question: Elicitation = serde_json::from_value(question).expect("a question");
            let mut asked = ToolElicitation::new(question);
            asked.carry = Some(json!({ "ticket": "TICKET-CARRY-7" }));
            return done(ToolOutput::Elicitation(asked));
        };
        push(&carried, ctx.carry.unwrap_or_default());
        done(json!({ "action": "accept", "content": answer }).into())
    })
}

/// The answer a page sends, an `ElicitResult`: an accepted form approves with its content. Client
/// input is untrusted, so the form is checked against what the tool asked for.
fn answer_of(payload: &Value) -> ApprovalAnswer {
    let content = &payload["content"];
    match (payload["action"].as_str(), content["email"].as_str(), content["topic"].as_str()) {
        (Some("accept"), Some(email), Some(topic)) => ApprovalAnswer::Approved {
            input: None,
            content: Some(json!({ "email": email, "topic": topic })),
        },
        _ => ApprovalAnswer::Denied { reason: None, action: Some(DenialAction::Decline) },
    }
}

/// given an agent whose tool asks for a contact form, when the run is served, then RUN_FINISHED
/// carries one elicitation interrupt with the message, the form and a responseSchema for the
/// answer, and never the carried state; and the answer the page sends back reaches the tool with
/// its carried state
#[test]
fn a_tool_asks_for_a_form_and_gets_its_answer() {
    let (tasks, carried, asked) = (Tasks::default(), Seen::default(), Heard::default());
    let script = vec![
        reply(&[], &[("call-ask", "ask_contact", "{}")]),
        reply(&["We will reply to ada@example.org."], &[]),
    ];
    let (agent, _) = scripted(script, vec![Arc::new(ask_contact(&carried))]);
    let start = |_| done(AguiStart::new("I cannot sign in.", ()).into());
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    options.interrupts = Some(recording(&asked));
    let recorded = asked.clone();
    options.resume = Some(Arc::new(move |ctx: AguiRequestContext| {
        let (request, state) = paused(&recorded);
        let entry = ctx.body.resume.iter().flatten().next();
        let payload = entry.and_then(|entry| entry.payload.clone()).unwrap_or_default();
        let approvals = Approvals::from_iter([(request.request_id, answer_of(&payload))]);
        done(AguiResume::new(state, approvals, ()).into())
    }));
    let handle = agui_handler(options);

    let first = client_run(&tasks, &handle, &run_body("run-1"));

    // The carried state stays on the server.
    assert!(!first.text.contains("TICKET-CARRY-7"));
    let (request, _) = paused(&asked);
    let interrupt = json!({
        "id": request.request_id,
        "reason": "elicitation",
        "message": "Which address should we reply to?",
        "toolCallId": "call-ask",
        // A generic client builds its answer from this schema, and lugos accepts it.
        "responseSchema": {
            "oneOf": [
                {
                    "type": "object",
                    "properties": { "action": { "const": "accept" }, "content": contact_form() },
                    "required": ["action", "content"],
                    "additionalProperties": false,
                },
                {
                    "type": "object",
                    "properties": { "action": { "enum": ["decline", "cancel"] } },
                    "required": ["action"],
                    "additionalProperties": false,
                },
            ],
        },
        "expiresAt": EXPIRES_AT,
        "metadata": { "lugos": { "effect": "read", "requestedSchema": contact_form() } },
    });
    assert_eq!(first.last()["outcome"], json!({ "type": "interrupt", "interrupts": [interrupt] }));

    let content = json!({ "email": "ada@example.org", "topic": "access" });
    let mut body = run_body("run-2");
    body["resume"] = json!([{
        "interruptId": request.request_id,
        "status": "resolved",
        "payload": { "action": "accept", "content": content },
    }]);
    let answered = client_run(&tasks, &handle, &body);

    let result = answered.events.iter().find(|event| event["type"] == "TOOL_CALL_RESULT");
    let result = result.expect("the tool's result");
    let expected = json!({ "action": "accept", "content": content });
    assert_eq!(result["toolCallId"], "call-ask");
    assert_eq!(result["content"], json!(expected.to_string()));
    assert_eq!(answered.last()["result"], "We will reply to ada@example.org.");
    assert_eq!(seen(&carried), [json!({ "ticket": "TICKET-CARRY-7" })]);
    assert!(!answered.text.contains("TICKET-CARRY-7"));

    // Anything else than an accepted form declines it.
    let declined = ApprovalAnswer::Denied { reason: None, action: Some(DenialAction::Decline) };
    assert_eq!(answer_of(&Value::Object(Map::new())), declined);
}
