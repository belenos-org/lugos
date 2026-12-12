// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/unit/resume.test.ts
//!
//! Two invariants no public seam shows, read from the module compiled in from the crate's source:
//! the request rebuilt from a pending record keeps its tool call's input as JSON text, although
//! the AG-UI interrupt drops it; and the ISO 8601 times computed by hand are right from year 0 to
//! 9999, where a usage test sees one date per run.

#[allow(dead_code)]
#[path = "../src/domain/input.rs"]
mod input;
#[allow(dead_code)]
#[path = "../src/domain/resume.rs"]
mod resume;

use lugos_core::ApprovalRecord;
use lugos_testing::seeded_random;
use resume::{iso_time, plan_resume, request_of};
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

/// rebuilds a tool request with its call and effect, and a middleware request without
#[test]
fn a_request_is_rebuilt_from_its_record() {
    let tool = record(json!({
        "callId": "call-1", "toolName": "publish", "input": { "text": "draft" },
        "effect": "write", "requestReason": "publish needs approval",
    }));
    let expected = json!({
        "requestId": "q1",
        "reason": "publish needs approval",
        "call": { "callId": "call-1", "name": "publish", "input": "{\"text\":\"draft\"}" },
        "effect": "write",
    });
    assert_eq!(json!(request_of(&tool)), expected);
    let middleware = request_of(&record(json!({})));
    assert_eq!(json!(middleware), json!({ "requestId": "q1", "reason": "" }));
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

/// The date `days` after 1970-01-01, counted year by year and month by month.
fn counted(mut days: i64) -> (i64, usize, i64) {
    let leap = |year: i64| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let length = |year| if leap(year) { 366 } else { 365 };
    let mut year = 1970;
    while days < 0 {
        year -= 1;
        days += length(year);
    }
    while days >= length(year) {
        days -= length(year);
        year += 1;
    }
    let february = if leap(year) { 29 } else { 28 };
    let months = [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut month = 0;
    while days >= months[month] {
        days -= months[month];
        month += 1;
    }
    (year, month + 1, days + 1)
}

/// writes what toISOString writes, on edge dates and seeded ones from year 0 to 9999
#[test]
fn times_are_written_as_iso_8601() {
    // Written by `toISOString`.
    let edges = [
        (0, "1970-01-01T00:00:00.000Z"),
        (-1, "1969-12-31T23:59:59.999Z"),
        (951_868_799_999, "2000-02-29T23:59:59.999Z"),
        (-2_203_891_200_000, "1900-03-01T00:00:00.000Z"),
        (4_107_499_200_000, "2100-02-28T12:00:00.000Z"),
        (7_258_118_400_000, "2200-01-01T00:00:00.000Z"),
        (253_402_300_799_999, "9999-12-31T23:59:59.999Z"),
        (-62_167_219_200_000, "0000-01-01T00:00:00.000Z"),
    ];
    for (ms, expected) in edges {
        assert_eq!(iso_time(ms), expected);
    }
    let mut random = seeded_random(6);
    for _ in 0..500 {
        let ms = random.int(-62_167_219_200_000, 253_402_300_799_999);
        let (year, month, day) = counted(ms.div_euclid(86_400_000));
        let rest = ms.rem_euclid(86_400_000);
        let (hours, minutes) = (rest / 3_600_000, rest % 3_600_000 / 60_000);
        let (seconds, millis) = (rest % 60_000 / 1000, rest % 1000);
        let expected = format!(
            "{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}.{millis:03}Z"
        );
        assert_eq!(iso_time(ms), expected, "{ms}");
    }
}
