// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/render-a-report-as-markdown.test.ts
//!
//! Task: render a golden-set report as a Markdown table, for a pull request or a job summary: the
//! exact bytes, which stay the same for the same report, and the cells a hostile case id cannot
//! break.

use lugos_evals::{GoldenSetReport, format_report};
use serde_json::json;

/// FR-EV2: given a GoldenSetReport with two scorers, scored and not-scored cases and long
/// decimals, and a copy with its scorers reordered, when formatReport renders them, then the
/// outputs are the same Markdown: scorers by name, cases in order, three decimals, not-scored cases
/// apart, no date
#[test]
fn the_same_report_renders_the_same_markdown() {
    // A report as run_golden_set returns it, or as read back from a stored JSON artefact.
    let report: GoldenSetReport = serde_json::from_value(json!({
        "cases": 3,
        "scorers": {
            "citationsInContext": { "mean": (1.0 / 3.0 + 1.0) / 2.0, "scored": 2, "notScored": 1 },
            "abstainedCorrectly": { "mean": 1.0 / 3.0, "scored": 3, "notScored": 0 },
        },
        "results": [
            { "caseId": "q2", "scores": {
                "citationsInContext": { "score": 1.0 / 3.0 }, "abstainedCorrectly": { "score": 1 } } },
            { "caseId": "q1", "scores": {
                "citationsInContext": { "score": 1 }, "abstainedCorrectly": { "score": 0 } } },
            { "caseId": "q3", "scores": {
                "citationsInContext": { "notScored": "no citation" },
                "abstainedCorrectly": { "score": 0 } } },
        ],
    }))
    .expect("a report");
    // The same report built in another order, as another run of the same code may produce it.
    let copy: GoldenSetReport = serde_json::from_value(json!({
        "cases": 3,
        "scorers": {
            "abstainedCorrectly": { "mean": 1.0 / 3.0, "scored": 3, "notScored": 0 },
            "citationsInContext": { "mean": (1.0 / 3.0 + 1.0) / 2.0, "scored": 2, "notScored": 1 },
        },
        "results": [
            { "caseId": "q2", "scores": {
                "abstainedCorrectly": { "score": 1 }, "citationsInContext": { "score": 1.0 / 3.0 } } },
            { "caseId": "q1", "scores": {
                "abstainedCorrectly": { "score": 0 }, "citationsInContext": { "score": 1 } } },
            { "caseId": "q3", "scores": {
                "abstainedCorrectly": { "score": 0 },
                "citationsInContext": { "notScored": "no citation" } } },
        ],
    }))
    .expect("a report");

    let outputs = [format_report(&report), format_report(&report), format_report(&copy)];

    assert_eq!(outputs[1], outputs[0]);
    assert_eq!(outputs[2], outputs[0]);
    assert_eq!(
        outputs[0],
        [
            "# Golden-set report",
            "",
            "Cases: 3",
            "",
            "## Scorers",
            "",
            "| Scorer | Mean | Scored | Not scored |",
            "| --- | ---: | ---: | ---: |",
            "| abstainedCorrectly | 0.333 | 3 | 0 |",
            "| citationsInContext | 0.667 | 2 | 1 |",
            "",
            "## Cases",
            "",
            "| Case | abstainedCorrectly | citationsInContext |",
            "| --- | ---: | ---: |",
            "| q2 | 1.000 | 0.333 |",
            "| q1 | 0.000 | 1.000 |",
            "| q3 | 0.000 | not scored |",
            "",
        ]
        .join("\n")
    );
}

/// given a scorer with no scored case and a case id holding a backslash, a pipe and a line break,
/// when formatReport renders the report, then the scorer reads "no scored case" and the id is
/// escaped (a backslash doubled, a pipe escaped, a line break folded) so the table keeps its shape
#[test]
fn hostile_ids_cannot_break_the_table() {
    let report: GoldenSetReport = serde_json::from_value(json!({
        "cases": 1,
        "scorers": { "judge|v2": { "mean": null, "scored": 0, "notScored": 1 } },
        "results": [{ "caseId": "q\\|1\nsecond line",
            "scores": { "judge|v2": { "notScored": "no judge model" } } }],
    }))
    .expect("a report");

    assert_eq!(
        format_report(&report),
        [
            "# Golden-set report",
            "",
            "Cases: 1",
            "",
            "## Scorers",
            "",
            "| Scorer | Mean | Scored | Not scored |",
            "| --- | ---: | ---: | ---: |",
            "| judge\\|v2 | no scored case | 0 | 1 |",
            "",
            "## Cases",
            "",
            "| Case | judge\\|v2 |",
            "| --- | ---: |",
            "| q\\\\\\|1 second line | not scored |",
            "",
        ]
        .join("\n")
    );
}
