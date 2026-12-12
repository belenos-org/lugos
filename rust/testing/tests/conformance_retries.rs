// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The retry fixtures, from the reference to Rust (ADR 0008, section 4, amended on 12 December
//! 2026): each case of `conformance/fixtures/retries/` is a run whose tool call runs again, after
//! a crash or because it returned a form. Each `record.json`, written by the reference, is loaded
//! into a fresh run store and resumed with its `resume.json`, as a second process would.

mod support;

use lugos_testing::canonical;
use support::runs;

/// The cases Rust does not resume as the reference yet (divergences D-62, `lugos-k8d`, and D-63,
/// `lugos-5is`). Each must still differ from the reference: the port that corrects one takes it out
/// of this list.
const PENDING: [&str; 8] = [
    "rerun-refuses",
    "rerun-throws",
    "retry-throws",
    "tool-gone-approved",
    "tool-gone-begun",
    "tool-gone-settled",
    "tool-now-end",
    "tool-now-read",
];

/// given the retry cases, when Rust resumes each record with resume.json, then the events equal
/// expected.jsonl and the record final-record.json canonically, but for the pending cases
#[test]
fn each_retried_call_resumes_in_rust() {
    let cases = runs::retry_cases();
    let names: Vec<&str> = cases.iter().map(|case| case.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "edited-after-begin",
            "edited-then-form",
            "hook-asks-begun",
            "hook-denies-begun",
            "hook-denies-settled",
            "idempotent-form-answered",
            "idempotent-form-declined",
            PENDING[0],
            PENDING[1],
            "retry-form-declined",
            PENDING[2],
            PENDING[3],
            PENDING[4],
            PENDING[5],
            PENDING[6],
            PENDING[7]
        ]
    );
    for case in &cases {
        let record = serde_json::from_str(&case.file("record.json")).expect("a run record");
        let resumed = runs::resume_record(&case.setup, record, None);
        let lines: String = resumed.lines.iter().flat_map(|line| [line.as_str(), "\n"]).collect();
        let record = serde_json::to_value(&resumed.record).expect("a record has a JSON form");
        let found = (lines, format!("{}\n", canonical(&record)));
        let expected = (case.file("expected.jsonl"), case.file("final-record.json"));
        if PENDING.contains(&case.name.as_str()) {
            assert_ne!(found, expected, "{}: no longer pending", case.name);
        } else {
            assert_eq!(found, expected, "{}", case.name);
        }
    }
}
