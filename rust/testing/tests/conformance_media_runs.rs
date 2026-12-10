// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The media run records in Rust (M21, ADR 0026 §6; FR-PMD7): the two media cases of
//! `conformance/fixtures/media/runs/` (an inline image in the run input, tool content waiting in
//! the state's tool results), run fixtures outside the closed list of `fixtures/runs/`. Each
//! `record.json`, written by the reference, is loaded into a fresh run store and resumed with its
//! `resume.json`, as a second process would.

mod support;

use lugos_testing::canonical;
use support::runs;

/// FR-PMD7: given each fixtures/media/runs/<case>/, when Rust loads record.json into a fresh run
/// store and resumes it with resume.json, then the events equal expected.jsonl and the record
/// final-record.json canonically
#[test]
fn each_media_record_resumes_in_rust() {
    let cases = runs::media_cases();
    let names: Vec<&str> = cases.iter().map(|case| case.name.as_str()).collect();
    assert_eq!(names, ["tool-content", "user-image"]);
    for case in &cases {
        let record = serde_json::from_str(&case.file("record.json")).expect("a run record");
        let resumed = runs::resume_record(&case.setup, record, None);
        let lines: String = resumed.lines.iter().flat_map(|line| [line.as_str(), "\n"]).collect();
        assert_eq!(lines, case.file("expected.jsonl"), "{}: expected.jsonl", case.name);
        let record = serde_json::to_value(&resumed.record).expect("a record has a JSON form");
        assert_eq!(
            format!("{}\n", canonical(&record)),
            case.file("final-record.json"),
            "{}: final-record.json",
            case.name
        );
    }
}
