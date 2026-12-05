// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/default-report.test.ts
//!
//! FR-EVL0 (ADR 0014, section 2): with no new option, the report, its Markdown and the threshold
//! check are exactly 0.9.0's. The literals below are the reference's, captured from 0.9.0.

mod support;

use futures::executor::block_on;
use futures::future::{FutureExt, ready};
use futures::stream::{self, StreamExt};
use lugos_core::OutputCheck;
use lugos_evals::{
    EvalCase, GoldenSet, RunEvents, ScoreResult, ScoredRun, ThresholdCheck, abstained_correctly,
    check_thresholds, define_scorer, format_report, run_golden_set, schema_valid,
};
use lugos_testing::canonical;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use support::event;

fn cases() -> Vec<EvalCase> {
    let labelled = |id: &str, label: bool| {
        let mut case = EvalCase::new(id);
        case.should_abstain = Some(label);
        case
    };
    vec![labelled("answered", false), labelled("abstained", true), EvalCase::new("unlabelled")]
}

fn recorded(case: &EvalCase, _trial: u64) -> Result<RunEvents, lugos_core::LugosError> {
    let output = if case.id == "abstained" { "" } else { "Within 14 days." };
    let call = json!({ "callId": "c1", "name": "search", "input": "{\"q\":\"refunds\"}" });
    Ok(stream::iter([
        event(json!({ "type": "run.started", "runId": format!("run-{}", case.id), "agent": "help-desk" })),
        event(json!({ "type": "step.started", "step": 1 })),
        event(json!({ "type": "tool.call", "call": call })),
        event(json!({ "type": "run.finished", "stopReason": "end", "output": output })),
    ])
    .boxed())
}

/// A validator accepting a non-empty text.
pub fn any_string() -> OutputCheck {
    Arc::new(|value: Value| {
        let valid = value.as_str().is_some_and(|text| !text.is_empty());
        ready(Ok(if valid { Ok(value) } else { Err(vec!["empty".to_owned()]) })).boxed()
    })
}

/// FR-EVL0: given existing golden sets with no new option, when runGoldenSet, formatReport and
/// checkThresholds run, then the output is deep-equal to 0.9.0 and carries no new key
#[test]
fn the_default_report_is_the_090_report() {
    let scorers = vec![
        abstained_correctly(Arc::new(|run: ScoredRun<'_>| {
            run.result.output == Some(Value::String(String::new()))
        })),
        schema_valid(any_string()),
        define_scorer("judge", |input| {
            let result = if input.case.id == "answered" {
                ScoreResult::scored(0.5)
            } else {
                ScoreResult::not_scored("no judge model")
            };
            ready(Ok(result)).boxed()
        })
        .expect("a named scorer"),
    ];

    let report = block_on(run_golden_set(&GoldenSet::new(cases(), recorded, scorers)))
        .expect("the set runs");

    let expected = json!({
        "cases": 3,
        "scorers": {
            "abstainedCorrectly": { "mean": 1, "scored": 2, "notScored": 1 },
            "schemaValid": { "mean": 2.0 / 3.0, "scored": 3, "notScored": 0 },
            "judge": { "mean": 0.5, "scored": 1, "notScored": 2 },
        },
        "results": [
            {
                "caseId": "answered",
                "scores": {
                    "abstainedCorrectly": { "score": 1 },
                    "schemaValid": { "score": 1 },
                    "judge": { "score": 0.5 },
                },
            },
            {
                "caseId": "abstained",
                "scores": {
                    "abstainedCorrectly": { "score": 1 },
                    "schemaValid": { "score": 0 },
                    "judge": { "notScored": "no judge model" },
                },
            },
            {
                "caseId": "unlabelled",
                "scores": {
                    "abstainedCorrectly": { "notScored": "case unlabelled has no shouldAbstain label" },
                    "schemaValid": { "score": 1 },
                    "judge": { "notScored": "no judge model" },
                },
            },
        ],
    });
    assert_eq!(canonical(&json!(report)), canonical(&expected));
    assert_eq!(format_report(&report), MARKDOWN_090);
    let minimums = BTreeMap::from([("judge".to_owned(), 0.6), ("schemaValid".to_owned(), 0.5)]);
    let check = |scorer: &str, minimum: f64, mean: f64, passed: bool| ThresholdCheck {
        scorer: scorer.to_owned(),
        minimum,
        mean: Some(mean),
        passed,
        reason: None,
    };
    assert_eq!(
        check_thresholds(&report, &minimums).expect("known names"),
        [check("judge", 0.6, 0.5, false), check("schemaValid", 0.5, 2.0 / 3.0, true)]
    );
}

const MARKDOWN_090: &str = "# Golden-set report

Cases: 3

## Scorers

| Scorer | Mean | Scored | Not scored |
| --- | ---: | ---: | ---: |
| abstainedCorrectly | 1.000 | 2 | 1 |
| judge | 0.500 | 1 | 2 |
| schemaValid | 0.667 | 3 | 0 |

## Cases

| Case | abstainedCorrectly | judge | schemaValid |
| --- | ---: | ---: | ---: |
| answered | 1.000 | 0.500 | 1.000 |
| abstained | 1.000 | not scored | 0.000 |
| unlabelled | not scored | not scored | 1.000 |
";
