// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/read-a-golden-set-from-jsonl.test.ts
//!
//! Task: read the cases of a golden set from a JSONL file versioned with the application, and the
//! errors a hand-edited dataset meets.

use lugos_core::ErrorCode;
use lugos_evals::{EvalCase, read_cases};
use serde_json::{Map, Value, json};

/// A case with its id, its `shouldAbstain` label when given, and its other keys.
fn case(id: &str, should_abstain: Option<bool>, fields: Value) -> EvalCase {
    let mut case = EvalCase::new(id);
    case.should_abstain = should_abstain;
    case.fields = fields.as_object().cloned().unwrap_or_else(Map::new);
    case
}

/// FR-EV1: given JSONL text with three cases, a blank line and a trailing newline; texts with a
/// line that is not JSON, a line holding an array, a case without a string id, and a repeated id,
/// when readCases reads each, then the first gives the three cases in file order; each other throws
/// LugosConfigError naming the line number
#[test]
fn read_cases_keeps_file_order_and_names_the_line_of_each_mistake() {
    // In an application: `let text = std::fs::read_to_string("golden-set.jsonl")?`.
    let text = [
        r#"{"id":"refund-delay","question":"When are refunds paid?","shouldAbstain":false,"tags":["billing"]}"#,
        r#"{"id":"office-cat","question":"Which colour is the office cat?"}"#,
        "",
        r#"{"id":"opening-hours","question":"When do you open?","shouldAbstain":true}"#,
        "",
    ]
    .join("\n");

    let cases = read_cases(&text).expect("the dataset reads");

    // File order is kept, and every other field of a line travels with its case.
    assert_eq!(
        cases,
        vec![
            case(
                "refund-delay",
                Some(false),
                json!({ "question": "When are refunds paid?", "tags": ["billing"] }),
            ),
            case("office-cat", None, json!({ "question": "Which colour is the office cat?" })),
            case("opening-hours", Some(true), json!({ "question": "When do you open?" })),
        ]
    );
    // `id` and `should_abstain` are typed; the other fields are JSON, for the caller to check.
    let question = cases[0].fields.get("question").and_then(Value::as_str).unwrap_or_default();
    assert_eq!(question, "When are refunds paid?");

    // Each mistake names its line, counted from 1, so the dataset can be fixed by hand.
    let mistakes = [
        ("{\"id\":\"q1\"}\n{\"id\": \"q2\",\n", "line 2: not JSON"),
        ("{\"id\":\"q1\"}\n\n[\"q2\"]\n", "line 3: not a JSON object"),
        ("null", "line 1: not a JSON object"),
        ("{\"id\":\"q1\"}\n{\"id\":2,\"question\":\"two\"}\n", "line 2: no string id"),
        ("{\"id\":\"q1\",\"shouldAbstain\":\"yes\"}", "line 1: shouldAbstain is not a boolean"),
        (
            "{\"id\":\"q1\"}\n{\"id\":\"q2\"}\n\n{\"id\":\"q1\"}\n",
            "line 4: id q1 already on line 1",
        ),
    ];
    for (dataset, message) in mistakes {
        let error = read_cases(dataset).expect_err(message);
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert!(error.message.contains(message), "{} lacks {message}", error.message);
    }
}

/// given a file saved with Windows line ends and whitespace-only lines, when readCases reads it,
/// then the cases come back without the blank lines
#[test]
fn windows_line_ends_and_blank_lines_are_skipped() {
    let cases = read_cases("{\"id\":\"q1\"}\r\n   \r\n{\"id\":\"q2\"}").expect("the dataset reads");
    assert_eq!(cases, vec![EvalCase::new("q1"), EvalCase::new("q2")]);
    assert_eq!(read_cases("").expect("an empty dataset reads"), Vec::new());
}
