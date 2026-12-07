// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/usage/write-audit-entries-as-json-lines.test.ts
//!
//! Task: keep an audit trail as JSON lines, one entry per line, with the sink the audit wrappers
//! write to.

use futures::FutureExt;
use futures::executor::block_on;
use lugos_governance::{AuditContent, AuditEntry, AuditOptions, AuditSink};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// given a sink that appends JSON lines, when it receives audit entries, then each line parses
/// back to its entry and holds strings, numbers and booleans only
#[test]
fn write_audit_entries_as_json_lines() {
    let lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let held = Arc::clone(&lines);
    // The sink is yours: a file, a log pipeline or a table. It is awaited, and when it fails the
    // audited operation fails with `audit_failed` (fail-closed): wrap it yourself to fail open.
    let sink: AuditSink = Arc::new(move |entry: AuditEntry| {
        let line = serde_json::to_string(&entry).map(|line| format!("{line}\n"));
        let pushed = line.map(|line| held.lock().expect("unpoisoned").push(line));
        async move { Ok(pushed?) }.boxed()
    });
    let mut options = AuditOptions::new(move |entry| sink(entry), Arc::new(fixed_clock(1_000, 0)));
    options.actor = Some("ops".to_owned());
    options.tenant = Some("A".to_owned());

    let entries = [
        json!({
            "type": "store.deleted", "at": 1_000, "actor": "ops", "tenant": "A", "store": "run",
            "id": "run-1", "outcome": "ok",
        }),
        json!({
            "type": "store.pruned", "at": 1_000, "actor": "ops", "tenant": "A",
            "store": "conversation", "count": 2, "before": 500,
        }),
    ];
    for entry in &entries {
        let entry: AuditEntry = serde_json::from_value(entry.clone()).expect("an entry");
        block_on((options.sink)(entry)).expect("written");
    }

    let lines = lines.lock().expect("unpoisoned").clone();
    let parsed: Vec<Value> =
        lines.iter().map(|line| serde_json::from_str(line).expect("JSON")).collect();
    assert_eq!(parsed, entries);
    assert!(
        lines.iter().all(|line| line.ends_with('\n') && !line[..line.len() - 1].contains('\n'))
    );
    for value in parsed.iter().flat_map(|entry| entry.as_object().expect("an object").values()) {
        assert!(value.is_string() || value.is_number() || value.is_boolean());
    }

    // Content stays out of entries by default: free-text reasons only with `AuditContent::Entry`.
    assert_eq!(options.content, AuditContent::None);
    let outcome: Option<String> = AuditEntry::default().outcome;
    assert_eq!(outcome, None);
}
