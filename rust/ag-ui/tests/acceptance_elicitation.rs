// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/elicitation.test.ts
//!
//! The elicitation interrupt (ADR 0007, section 4): FR-ASK5.

mod support;

use lugos_ag_ui::{AguiHandlerOptions, agui_handler};
use lugos_core::AgentEvent;
use serde_json::{Value, json};
use support::{
    EXPIRES_AT, Heard, Tasks, ask, client_run, posted, recording, reply, run_body, scripted, seen,
    start,
};

/// FR-ASK5: given an agent whose ask call interrupts, served with an interrupts hook that records
/// its arguments and gives an expiresAt, when the client runs it, then the hook receives the
/// interrupt events and the request context (request, body) of that AG-UI run; RUN_FINISHED has
/// outcome interrupt with one interrupt { id, reason: 'elicitation', message, toolCallId,
/// responseSchema, expiresAt }: id is the requestId; message equals the input's message;
/// responseSchema is the oneOf of ADR 0007, section 4, whose accept branch's content equals the
/// input's requestedSchema; metadata.lugos.requestedSchema equals it too; each event passes the
/// schema; the client completes the stream
#[test]
fn fr_ask5_a_question_is_an_elicitation_interrupt() {
    let schema = json!({
        "type": "object",
        "properties": {
            "email": { "type": "string", "format": "email", "title": "Email" },
            "topic": { "type": "string", "enum": ["billing", "access"] },
            "urgent": { "type": "boolean", "default": false },
        },
        "required": ["email", "topic"],
    });
    let input =
        json!({ "message": "Which address should we reply to?", "requestedSchema": schema });
    let tasks = Tasks::default();
    let script = vec![reply(&[], &[("call-ask", "ask", &input.to_string())])];
    let mut options =
        AguiHandlerOptions::new(scripted(script, vec![ask()]).0, start, tasks.spawn());
    let heard = Heard::default();
    options.interrupts = Some(recording(&heard));
    let client = client_run(&tasks, &agui_handler(options), &run_body("r1"));

    let [(events, ctx)] = &seen(&heard)[..] else { panic!("the hook was not called once") };
    let [AgentEvent::Interrupt { request, .. }] = &events[..] else {
        panic!("not one interrupt: {events:?}");
    };
    assert_eq!(json!(request.elicitation), input);
    assert_eq!(*ctx.request, posted(&run_body("r1")));
    assert_eq!((&*ctx.body.thread_id, &*ctx.body.run_id), ("t1", "r1"));
    let message: Value = json!(ctx.body.messages[0]);
    assert_eq!((&message["role"], &message["content"]), (&json!("user"), &json!("Hello")));

    let interrupt = json!({
        "id": request.request_id,
        "reason": "elicitation",
        "message": input["message"],
        "toolCallId": "call-ask",
        "responseSchema": {
            "oneOf": [
                {
                    "type": "object",
                    "properties": { "action": { "const": "accept" }, "content": schema },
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
        "metadata": { "lugos": { "effect": "read", "requestedSchema": schema } },
    });
    let last = client.last();
    assert_eq!(last["type"], "RUN_FINISHED");
    assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": "interrupted" } }));
    assert_eq!(last["outcome"], json!({ "type": "interrupt", "interrupts": [interrupt] }));
}
