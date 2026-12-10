// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The Rust run writer of the `interop` stage (ADR 0018, section 5; decisions, 4 Dec, "M15 T4"):
//! it runs the writing part of every run case up to its interrupt, its kill point or its abort,
//! and writes the record the run store then holds (and the conversation) under
//! `conformance/out/rust/runs/<case>/`, where the reference reads and resumes it. The two media
//! cases of `conformance/fixtures/media/runs/` (M21, ADR 0026 §6) are written the same way to
//! `conformance/out/rust/media/<case>/`.

mod support;

use lugos_testing::canonical;
use std::path::Path;
use support::runs::{self, Case};

/// The record (and conversation) the case's writing part leaves, as canonical text.
fn write(case: &Case) -> (String, Option<String>) {
    let written = runs::write_record(&case.setup);
    let text = |value: &serde_json::Value| format!("{}\n", canonical(value));
    let record = text(&serde_json::to_value(&written.record).expect("a record has a JSON form"));
    let conversation = written.conversation.as_ref().map(text);
    for (key, count) in written.write_executions() {
        assert!(count <= 1, "{}: the write call {key} ran {count} times", case.name);
    }
    (record, conversation)
}

/// FR-LANG24: given the scenarios of the six run cases, in Rust, when rs-test runs each up to its
/// interrupt, kill point or abort and writes conformance/out/rust/runs/<case>/record.json, then
/// each written record (and conversation) equals the reference's record.json canonically
#[test]
fn each_run_case_writes_the_reference_record() {
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/out/rust/runs");
    let cases = runs::cases();
    assert_eq!(cases.len(), 10, "the ten folders of the six run cases");
    for case in &cases {
        let (record, conversation) = write(case);
        let folder = out.join(&case.name);
        std::fs::create_dir_all(&folder).expect("the out folder can be created");
        std::fs::write(folder.join("record.json"), &record).expect("the record is written");
        if let Some(conversation) = &conversation {
            std::fs::write(folder.join("conversation.json"), conversation)
                .expect("the conversation is written");
        }
        assert_eq!(record, case.file("record.json"), "{}: record.json", case.name);
        assert_eq!(
            conversation,
            case.optional_file("conversation.json"),
            "{}: conversation.json",
            case.name
        );
    }
}

/// FR-PMD7: given the two media cases of fixtures/media/runs/, in Rust, when rs-test runs each up
/// to its interrupt and writes conformance/out/rust/media/<case>/record.json, then each written
/// record equals the reference's record.json canonically
#[test]
fn each_media_case_writes_the_reference_record() {
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/out/rust/media");
    let _ = std::fs::remove_dir_all(&out);
    let cases = runs::media_cases();
    let names: Vec<&str> = cases.iter().map(|case| case.name.as_str()).collect();
    assert_eq!(names, ["tool-content", "user-image"]);
    for case in &cases {
        let (record, _) = write(case);
        let folder = out.join(&case.name);
        std::fs::create_dir_all(&folder).expect("the out folder can be created");
        std::fs::write(folder.join("record.json"), &record).expect("the record is written");
        assert_eq!(record, case.file("record.json"), "{}: record.json", case.name);
    }
}
