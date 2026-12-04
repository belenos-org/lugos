// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/check-that-citations-were-retrieved.test.ts
//!
//! Task: check that the passages an answer cites were really retrieved during that run: which
//! tool results count as retrieval, and when a run cannot be scored.

mod support;

use futures::executor::block_on;
use lugos_core::AgentEvent;
use lugos_evals::{CitationsOptions, Passage, ScoreResult, Scorer, citations_in_context};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{cited_in_text, passage_from, recorded_run, tool_result};

fn passage(id: &str) -> Passage {
    passage_from(id, json!({ "title": id }))
}

fn search(found: &[Passage]) -> AgentEvent {
    tool_result("search", json!({ "abstain": found.is_empty(), "passages": found }), "value")
}

/// The scorer, reading `[passage id]` citations, from `tool` when given.
fn scorer(tool: Option<&str>) -> Scorer {
    let mut options = CitationsOptions::new(Arc::new(cited_in_text));
    options.tool = tool.map(str::to_owned);
    citations_in_context(options)
}

fn score(scorer: &Scorer, events: Vec<AgentEvent>, answer: &str) -> ScoreResult {
    block_on(scorer.score(&recorded_run(events, answer))).expect("a result")
}

fn citing(passages: Value) -> Value {
    json!({ "abstain": false, "passages": passages })
}

/// FR-SC2: given a run that cites retrieved and unretrieved passage ids read by a caller cited
/// accessor, when citationsInContext scores it, then the score is the share of cited ids retrieved
/// in that run and an answer without citations is not scored
#[test]
fn the_score_is_the_share_of_cited_ids_retrieved() {
    let scorer = scorer(Some("search"));
    let retrieved =
        || vec![search(&[passage("refunds#0"), passage("refunds#1"), passage("hours#0")])];

    // Four distinct ids cited, two of them retrieved; citing refunds#0 twice does not count twice.
    let citing = "Yes [refunds#0] [refunds#0], since [hours#0], see [cat#4] and [hr#1].";
    // The most common run: it retrieved three passages and cites one of them. Retrieving more
    // than the answer cites does not lower the score.
    let focused = "Within 14 days [refunds#1].";

    assert_eq!(scorer.name, "citationsInContext");
    assert_eq!(score(&scorer, retrieved(), citing), ScoreResult::scored(0.5));
    assert_eq!(score(&scorer, retrieved(), focused), ScoreResult::scored(1.0));
    assert_eq!(
        score(&scorer, retrieved(), "Yes."),
        ScoreResult::not_scored("the answer cites no passage")
    );
}

/// given the retrieval tool named, when other tools, error results and plain-text results are in
/// the run, then only the value results of that tool count as retrieved
#[test]
fn only_the_value_results_of_the_named_tool_count() {
    let events = vec![
        search(&[passage("refunds#0")]),
        tool_result("crm", citing(json!([passage("hours#0")])), "value"),
        // An error result counts for nothing, even when its output has the citation shape.
        tool_result("search", citing(json!([passage("hours#0")])), "error"),
        tool_result("search", json!("plain text"), "value"),
    ];

    assert_eq!(
        score(&scorer(Some("search")), events, "See [refunds#0] and [hours#0]."),
        ScoreResult::scored(0.5)
    );
}

/// given no tool named, when two tools return results in the citation shape and a third returns
/// passages without abstain, then the first two count as retrieved and the third does not
#[test]
fn without_a_tool_every_result_in_the_citation_shape_counts() {
    let events = vec![
        search(&[passage("refunds#0")]),
        tool_result("crm", citing(json!([passage("hours#0")])), "value"),
        // Not the citation shape `{ abstain, passages }`: not read as retrieval.
        tool_result("notes", json!({ "passages": [passage("cat#4")] }), "value"),
    ];

    assert_eq!(
        score(&scorer(None), events, "See [refunds#0], [hours#0] and [cat#4]."),
        ScoreResult::scored(2.0 / 3.0)
    );
}

/// given a retrieval result that was truncated or holds a malformed passage, when
/// citationsInContext scores the run, then the run is not scored, since a hidden passage must
/// never pass
#[test]
fn a_truncated_or_malformed_result_is_not_scored() {
    let scorer = scorer(Some("search"));
    let truncated = vec![
        search(&[passage("refunds#0")]),
        tool_result(
            "search",
            json!({ "truncated": true, "originalBytes": 90_000, "preview": "{\"abstain\":false" }),
            "value",
        ),
    ];
    let malformed = vec![tool_result("search", citing(json!([{ "id": "refunds#0" }])), "value")];
    // A truncated result of another tool hides no retrieval of the named one.
    let other_truncated = vec![
        search(&[passage("refunds#0")]),
        tool_result(
            "crm",
            json!({ "truncated": true, "originalBytes": 9, "preview": "" }),
            "value",
        ),
    ];

    assert_eq!(
        score(&scorer, truncated, "See [refunds#0]."),
        ScoreResult::not_scored("the result of tool search was truncated")
    );
    assert_eq!(
        score(&scorer, malformed, "See [refunds#0]."),
        ScoreResult::not_scored("a retrieved passage is malformed")
    );
    assert_eq!(score(&scorer, other_truncated, "See [refunds#0]."), ScoreResult::scored(1.0));
}
