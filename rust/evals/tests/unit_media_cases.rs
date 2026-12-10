// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Cases from runs with media (ADR 0025 §5): `case_from_run` keeps a text-only input as its
//! text, as before M20, and otherwise the parts of the run's input, URLs included. Ports
//! `packages/evals/test/unit/media-cases.test.ts` (M20), under `Ports: none` until the pin moves
//! (ADR 0026 §7).

use lugos_core::{AgentEvent, RunInput, RunRecord, UserPart};
use lugos_evals::{RunSource, case_from_run};
use serde_json::{Value, json};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

fn parts() -> Value {
    json!([
        { "type": "text", "text": "Is this invoice paid?" },
        { "type": "image", "mediaType": "image/png", "data": PNG_DATA },
        {
            "type": "file", "mediaType": "application/pdf", "filename": "report.pdf",
            "url": "https://files.example.test/report.pdf?sig=abc",
        },
    ])
}

/// A record of a run ended with `end`, whose user message holds `content`.
fn record(content: Value, conversation: Option<Value>) -> RunRecord {
    let mut state = json!({
        "version": 1, "runId": "run-1", "agent": "billing",
        "messages": [
            { "role": "system", "content": "Answer from the invoices." },
            { "role": "user", "content": content },
            { "role": "assistant", "content": [{ "type": "text", "text": "Paid on 3 May." }] },
        ],
        "step": 1, "usage": { "inputTokens": 10, "outputTokens": 5 },
        "pendingToolCalls": [], "toolResults": [], "approvals": [],
    });
    if let Some(conversation) = conversation {
        state["conversation"] = conversation;
    }
    serde_json::from_value(json!({
        "runId": "run-1", "status": "ended", "version": 2, "journal": [],
        "end": { "stopReason": "end", "output": "Paid on 3 May." }, "state": state,
    }))
    .expect("a record")
}

fn input_of(source: RunSource<'_>) -> Value {
    serde_json::to_value(case_from_run(source).expect("a case").input).expect("JSON")
}

/// FR-MED13: given records with a text-only input and with an input holding an image and a PDF,
/// in a user message and as a conversation input, when caseFromRun reads them, then the first
/// gives the same string as before M20 and the others their parts
#[test]
fn a_text_input_stays_a_string_and_media_inputs_keep_their_parts() {
    let text = record(json!([{ "type": "text", "text": "Is it paid?" }]), None);
    let case = case_from_run(RunSource::Record { record: &text, id: None }).expect("a case");
    assert_eq!(
        serde_json::to_value(case).expect("JSON"),
        json!({
            "id": "run-1",
            "input": "Is it paid?",
            "expected": { "output": "Paid on 3 May.", "trajectory": [] },
        })
    );

    let media = record(parts(), None);
    assert_eq!(input_of(RunSource::Record { record: &media, id: None }), parts());

    let conversation = json!({ "id": "conv-1", "input": parts() });
    let stored = record(json!([{ "type": "text", "text": "earlier" }]), Some(conversation));
    assert_eq!(input_of(RunSource::Record { record: &stored, id: None }), parts());

    let input: Vec<UserPart> = serde_json::from_value(parts()).expect("parts");
    let events: Vec<AgentEvent> = serde_json::from_value(json!([
        { "type": "run.started", "runId": "run-2", "agent": "billing" },
        { "type": "run.finished", "stopReason": "end", "output": "Paid." },
    ]))
    .expect("events");
    let input = RunInput::from(input);
    assert_eq!(
        input_of(RunSource::Events { id: "case-1", input: &input, events: &events }),
        parts()
    );
}
