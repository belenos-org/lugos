// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/heuristics.test.ts
//!
//! FR-EVL22: the heuristic scorers (ADR 0014, section 10), each against `case.expected.output`.
//! The embedder is the word embedder of `support`, standing in for the reference's
//! `hashEmbedder`, which comes to `lugos-testing` with `lugos-rag` (M15 T21b).

mod support;

use futures::executor::block_on;
use lugos_evals::{Scorer, embedding_similarity, exact_match, includes, json_match, regex_match};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{WordEmbedder, answered};

/// The score, or the not-scored code.
fn value(scorer: &Scorer, expected: Option<Value>, output: Value) -> Result<f64, String> {
    let result = block_on(scorer.score(&answered(expected, output))).expect("scored");
    result.score().ok_or_else(|| match &result.outcome {
        lugos_evals::Outcome::NotScored { code, .. } => {
            code.map_or("not_applicable", lugos_evals::NotScoredCode::as_str).to_owned()
        }
        lugos_evals::Outcome::Scored { .. } => unreachable!(),
    })
}

/// FR-EVL22: given exactMatch, includes, jsonMatch with ignored keys, regexMatch and
/// embeddingSimilarity on hashEmbedder, when cases are scored, then the expected scores hold, and
/// a case without expected.output or a zero vector is not scored
#[test]
fn heuristics_score_against_the_expected_output() {
    let within = json!("Within 14 days.");
    assert_eq!(value(&exact_match(), Some(within.clone()), within.clone()), Ok(1.0));
    assert_eq!(value(&exact_match(), Some(within.clone()), json!("within 14 days.")), Ok(0.0));
    assert_eq!(
        value(&exact_match(), Some(json!({ "a": 1, "b": [2] })), json!({ "b": [2], "a": 1 })),
        Ok(1.0)
    );

    assert_eq!(value(&includes(), Some(json!("14 days")), json!("Refunds take 14 days.")), Ok(1.0));
    assert_eq!(
        value(&includes(), Some(json!("14 days")), json!("Refunds take two weeks.")),
        Ok(0.0)
    );

    let ignoring = json_match(vec!["id".to_owned(), "at".to_owned()]);
    let expected =
        json!({ "order": { "id": "x", "total": 30, "lines": [{ "sku": "A", "at": 1 }] } });
    let other = json!({ "order": { "id": "y", "total": 30, "lines": [{ "sku": "A", "at": 2 }] } });
    assert_eq!(value(&ignoring, Some(expected.clone()), other), Ok(1.0));
    let text = json!({ "order": { "total": 30, "lines": [{ "sku": "A" }] } }).to_string();
    assert_eq!(value(&ignoring, Some(expected.clone()), json!(text)), Ok(1.0));
    let changed = json!({ "order": { "id": "x", "total": 31, "lines": [{ "sku": "A" }] } });
    assert_eq!(value(&ignoring, Some(expected.clone()), changed), Ok(0.0));
    assert_eq!(value(&json_match(vec![]), Some(expected), json!("not json")), Ok(0.0));

    let pattern = json!("^Within \\d+ days\\.$");
    assert_eq!(value(&regex_match(), Some(pattern.clone()), json!("Within 14 days.")), Ok(1.0));
    assert_eq!(value(&regex_match(), Some(pattern), json!("In 14 days.")), Ok(0.0));

    let similar = embedding_similarity(Arc::new(WordEmbedder { dimensions: 64 }));
    let text = json!("refunds within fourteen days");
    let same = value(&similar, Some(text.clone()), text.clone()).expect("scored");
    assert!((same - 1.0).abs() < 5e-10, "{same}");
    let related = value(&similar, Some(text), json!("refunds take fourteen days")).expect("scored");
    assert!(related > 0.0 && related < 1.0, "{related}");

    for scorer in [exact_match(), includes(), json_match(vec![]), regex_match(), similar.clone()] {
        assert_eq!(value(&scorer, None, json!("anything")), Err("not_applicable".to_owned()));
    }
    // A text without tokens embeds to a zero vector: no angle, so not scored.
    assert_eq!(
        value(&similar, Some(json!("refunds")), json!("...")),
        Err("not_applicable".to_owned())
    );
}
