// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The order in which a resume is refused, which no reference test states, read from the module
//! compiled in from the crate's source.

#[allow(dead_code)]
#[path = "../src/domain/input.rs"]
mod input;
#[allow(dead_code)]
#[path = "../src/domain/resume.rs"]
mod resume;

use lugos_core::ApprovalRecord;
use resume::plan_resume;
use serde_json::{Value, json};

fn record(fields: Value) -> ApprovalRecord {
    let mut record = json!({
        "requestId": "q1", "runId": "run-1", "assignees": ["editor"], "createdAt": 0,
        "expiresAt": 10, "status": "pending", "version": 0,
    });
    for (key, value) in fields.as_object().into_iter().flatten() {
        record[key] = value.clone();
    }
    serde_json::from_value(record).expect("a record")
}

/// Answers by a user who may not answer one question and contradicts another answer get 403, not
/// 409, in either order: a stranger learns nothing of what was recorded.
#[test]
fn a_stranger_is_refused_before_a_contradiction_is_told() {
    let elicitation = json!({ "message": "Which one?", "requestedSchema": { "type": "object" } });
    let asked = record(json!({ "elicitation": elicitation }));
    let denied = record(json!({
        "requestId": "q2", "status": "denied", "answeredBy": "editor", "assignees": ["guest"],
    }));
    let entry = |id: &str, payload: Value| -> input::AguiResumeEntry {
        let entry = json!({ "interruptId": id, "status": "resolved", "payload": payload });
        serde_json::from_value(entry).expect("an entry")
    };
    let mut entries = vec![
        entry("q1", json!({ "action": "decline" })),
        entry("q2", json!({ "answer": "approved" })),
    ];
    let mut records = vec![Some(asked), Some(denied)];
    for _ in 0..2 {
        assert_eq!(plan_resume(&entries, records.clone(), "guest").err(), Some(403));
        entries.reverse();
        records.reverse();
    }
    // The asker is told of the contradiction.
    assert_eq!(plan_resume(&entries, records, "editor").err(), Some(409));
}
