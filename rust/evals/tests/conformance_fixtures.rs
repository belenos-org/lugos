// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The evals fixtures of `conformance/fixtures/evals/` (ADR 0018, section 13; FR-LANG32): each
//! golden set's `dataset.jsonl`, written by `format_cases` and read back by `read_cases`, and its
//! `report.md`, rendered by `format_report` from the report of `report.json`, byte for byte; and
//! each golden set end to end, its `setup.json` run through the data-driven runner and scored,
//! its report equal to `report.json`.

mod support;

use futures::executor::block_on;
use lugos_evals::{
    ArgsMode, EvalCase, Expected, GoldenSet, GoldenSetReport, Scorer, TrajectoryEntry,
    TrajectoryOptions, TrajectoryOrder, exact_match, format_cases, format_report, includes,
    json_match, read_cases, regex_match, run_golden_set, trajectory_match,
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

/// The text Rust writes for a dataset: the fixture's, but for divergence D-12, a JSON object
/// held in a case keeps its keys sorted where the reference keeps their insertion order.
fn sorted_keys(set: &str, text: &str) -> String {
    if set == "golden-set" {
        let insertion = r#"{"city":"Lyon","country":"France","at":1}"#;
        assert!(text.contains(insertion), "the fixture holds the object of D-12");
        return text.replace(insertion, r#"{"at":1,"city":"Lyon","country":"France"}"#);
    }
    text.to_owned()
}

/// Given each golden set's dataset.jsonl, when read_cases reads it and format_cases writes the
/// cases back, then the cases are the reference's and the text is the fixture's byte for byte, the
/// keys of a JSON object held in a case sorted (divergence D-12)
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

/// A scorer of `setup.json`, as data.
fn scorer_of(setup: &Value) -> Scorer {
    match setup["scorer"].as_str().expect("a scorer name") {
        "exactMatch" => exact_match(),
        "includes" => includes(),
        "regexMatch" => regex_match(),
        "jsonMatch" => {
            let ignore = setup["ignore"].as_array().into_iter().flatten();
            json_match(ignore.map(|key| key.as_str().expect("a key").to_owned()).collect())
        }
        "trajectoryMatch" => {
            let order = match setup["order"].as_str() {
                Some("same") => TrajectoryOrder::Same,
                Some("includes") => TrajectoryOrder::Includes,
                other => panic!("order {other:?} is not in the fixtures"),
            };
            let mut options = TrajectoryOptions::new(order);
            options.args = match setup["args"].as_str() {
                Some("exact") | None => ArgsMode::Exact,
                Some("partial") => ArgsMode::Partial,
                other => panic!("args {other:?} is not in the fixtures"),
            };
            trajectory_match(options)
        }
        other => panic!("unknown scorer {other}"),
    }
}

/// Given each golden set's setup.json, when its cases (read from dataset.jsonl) run through the
/// data-driven runner and run_golden_set scores them, then the report is report.json's
#[test]
fn golden_sets_reproduce_their_reports() {
    for set in SETS {
        let holder: Value = serde_json::from_str(&fixture(set, "setup.json")).expect("JSON");
        let setup: Value =
            serde_json::from_str(holder["setup"].as_str().expect("the setup's text"))
                .expect("JSON");
        let runs = setup["runs"].clone();
        let mut golden = GoldenSet::new(
            read_cases(&fixture(set, "dataset.jsonl")).expect("the dataset reads"),
            move |case: &EvalCase, trial: u64| {
                Ok(support::agents::run_of(&runs[format!("{}/{trial}", case.id)]))
            },
            setup["scorers"].as_array().expect("scorers").iter().map(scorer_of).collect(),
        );
        golden.run_ids = setup["runIds"].as_bool().unwrap_or(false);
        golden.trials = setup["trials"].as_u64();
        golden.pass_at = setup["passAt"].as_f64();

        let report = block_on(run_golden_set(&golden)).expect("the golden set runs");

        let holder: Value = serde_json::from_str(&fixture(set, "report.json")).expect("JSON");
        let text = holder["report"].as_str().expect("the report's canonical text");
        let expected: Value = serde_json::from_str(text).expect("JSON");
        assert_eq!(
            canonical(&json!(report)),
            canonical(&with_regex_dialect(set, expected)),
            "{set}"
        );
    }
}

/// The report Rust gives: the fixture's, but for divergence D-14. The `record` case's expected
/// output, read as a pattern, starts with `{`, which ECMAScript reads as a literal brace and the
/// `regex` crate refuses: that case's `regexMatch` is not scored (`scorer_failed`, the crate's
/// message) where the reference scores 0, and the scorer's summary counts it apart.
fn with_regex_dialect(set: &str, mut report: Value) -> Value {
    if set != "golden-set" {
        return report;
    }
    let record = &mut report["results"][1]["scores"]["regexMatch"];
    assert_eq!(*record, json!({ "score": 0 }), "the fixture scores the record case 0");
    *record = json!({
        "notScored": "regex parse error:\n    {\"at\":1,\"city\":\"Lyon\",\"country\":\"France\"}\n    ^\nerror: repetition operator missing expression",
        "code": "scorer_failed",
    });
    let summary = &mut report["scorers"]["regexMatch"];
    assert_eq!(*summary, json!({ "mean": 0.5, "scored": 2, "notScored": 1 }), "the fixture's");
    *summary = json!({ "mean": 1, "scored": 1, "notScored": 2 });
    report
}
