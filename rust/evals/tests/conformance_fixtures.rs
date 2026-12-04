// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The evals fixtures of `conformance/fixtures/evals/` (ADR 0018, section 13; FR-LANG32): each
//! golden set's `dataset.jsonl`, written by `format_cases` and read back by `read_cases`, and its
//! `report.md`, rendered by `format_report` from the report of `report.json`, byte for byte.

use lugos_evals::{
    EvalCase, Expected, GoldenSetReport, TrajectoryEntry, format_cases, format_report, read_cases,
};
use lugos_testing::canonical;
use serde_json::{Value, json};

const SETS: [&str; 2] = ["golden-set", "trials"];

fn fixture(set: &str, file: &str) -> String {
    let path =
        format!("{}/../../conformance/fixtures/evals/{set}/{file}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(path).expect("the fixture is readable")
}

/// A case with an expected output, and a trajectory when given.
fn expecting(id: &str, output: Value, trajectory: Option<Vec<TrajectoryEntry>>) -> EvalCase {
    let mut case = EvalCase::new(id);
    case.expected = Some(Expected { output: Some(output), trajectory, ..Expected::default() });
    case
}

/// The cases of each golden set, as `scripts/conformance/wave2/evals.ts` lists them.
fn cases_of(set: &str) -> Vec<EvalCase> {
    if set == "trials" {
        return ["steady", "flaky", "wrong"].map(|id| expecting(id, json!("yes"), None)).to_vec();
    }
    let lookup =
        TrajectoryEntry::Input { name: "lookup".to_owned(), input: json!({ "city": "Paris" }) };
    let mut unlabelled = EvalCase::new("no | expected\nanswer");
    unlabelled.should_abstain = Some(true);
    vec![
        expecting("capital", json!("Paris"), Some(vec![lookup])),
        expecting("record", json!({ "city": "Lyon", "country": "France", "at": 1 }), None),
        unlabelled,
    ]
}

/// The text Rust writes for a dataset: the fixture's, but for divergence D-11, a JSON object
/// held in a case keeps its keys sorted where the reference keeps their insertion order.
fn sorted_keys(set: &str, text: &str) -> String {
    if set == "golden-set" {
        let insertion = r#"{"city":"Lyon","country":"France","at":1}"#;
        assert!(text.contains(insertion), "the fixture holds the object of D-11");
        return text.replace(insertion, r#"{"at":1,"city":"Lyon","country":"France"}"#);
    }
    text.to_owned()
}

/// Given each golden set's dataset.jsonl, when read_cases reads it and format_cases writes the
/// cases back, then the cases are the reference's and the text is the fixture's byte for byte, the
/// keys of a JSON object held in a case sorted (divergence D-11)
#[test]
fn datasets_are_written_and_read_back() {
    for set in SETS {
        let text = fixture(set, "dataset.jsonl");

        let cases = read_cases(&text).expect("the dataset reads");

        assert_eq!(cases, cases_of(set), "{set}: the cases read");
        let written = format_cases(&cases_of(set));
        assert_eq!(written, sorted_keys(set, &text), "{set}: the text written");
        assert_eq!(format_cases(&cases), written, "{set}: the cases read, written again");
        for (ours, theirs) in written.lines().zip(text.lines()) {
            let parse = |line: &str| serde_json::from_str::<Value>(line).expect("JSON");
            assert_eq!(canonical(&parse(ours)), canonical(&parse(theirs)), "{set}: the same data");
        }
    }
}

/// Given each golden set's report.json, when format_report renders its report, then the Markdown
/// equals report.md byte for byte
#[test]
fn reports_render_as_the_fixture() {
    for set in SETS {
        let holder: Value = serde_json::from_str(&fixture(set, "report.json")).expect("JSON");
        let text = holder["report"].as_str().expect("the report's canonical text");
        let report: GoldenSetReport = serde_json::from_str(text).expect("a GoldenSetReport");

        assert_eq!(format_report(&report), fixture(set, "report.md"), "{set}");
        assert_eq!(canonical(&json!(report)), text, "{set}: the report reads back whole");
    }
}
