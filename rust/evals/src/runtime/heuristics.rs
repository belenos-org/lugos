// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Heuristic scorers (ADR 0014, section 10): each compares the run's output with the case's
//! `expected.output`, and a case without one is not scored.

use super::scorers::{ScoreFn, Scorer, built_in, named};
use crate::domain::json::to_json;
use crate::domain::score::{NotScoredCode, ScoreResult, ScorerInput};
use crate::domain::trajectory::equal;
use futures::FutureExt;
use lugos_core::{EmbeddingPort, EmbeddingRequest};
use serde_json::Value;
use std::collections::BTreeSet;
use std::sync::Arc;

fn binary(passed: bool) -> ScoreResult {
    ScoreResult::scored(if passed { 1.0 } else { 0.0 })
}

/// The expected output of the input's case.
fn expected_of(input: &ScorerInput) -> Option<&Value> {
    input.case.expected.as_ref().and_then(|expected| expected.output.as_ref())
}

/// Why a case without an expected output is not scored.
fn no_expected(input: &ScorerInput) -> ScoreResult {
    let reason = format!("case {} has no expected output", input.case.id);
    ScoreResult::not_scored(reason).with_code(NotScoredCode::NotApplicable)
}

/// A scorer comparing the run's output with the case's expected output.
fn against_expected(
    name: &'static str,
    compare: impl Fn(Option<&Value>, &Value) -> ScoreResult + Send + Sync + 'static,
) -> Scorer {
    built_in(name, move |input| match expected_of(input) {
        Some(expected) => compare(input.result.output.as_ref(), expected),
        None => no_expected(input),
    })
}

/// A JSON value as text: a string as is, anything else (no output: `null`) as its JSON text.
pub(crate) fn text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(value) => to_json(value),
        None => "null".to_owned(),
    }
}

/// The output as JSON data, its text parsed when `parse` is set; `None` for no output, or text
/// that is not JSON.
fn json(value: Option<&Value>, parse: bool) -> Option<Value> {
    match value? {
        Value::String(text) if parse => serde_json::from_str(text).ok(),
        value => Some(value.clone()),
    }
}

fn without(value: &Value, keys: &BTreeSet<String>) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(|item| without(item, keys)).collect()),
        Value::Object(entries) => Value::Object(
            entries
                .iter()
                .filter(|(key, _)| !keys.contains(*key))
                .map(|(key, item)| (key.clone(), without(item, keys)))
                .collect(),
        ),
        value => value.clone(),
    }
}

/// 1 when the output equals the expected output as JSON (key order free), else 0.
#[must_use]
pub fn exact_match() -> Scorer {
    against_expected("exactMatch", |actual, expected| {
        binary(json(actual, false).is_some_and(|output| equal(&output, expected, false)))
    })
}

/// 1 when the output text contains the expected text, else 0; JSON values compare as JSON text.
#[must_use]
pub fn includes() -> Scorer {
    against_expected("includes", |actual, expected| {
        binary(text(actual).contains(&text(Some(expected))))
    })
}

/// 1 when the output, parsed when it is JSON text, equals the expected output once the keys in
/// `ignore` are removed at any depth, else 0.
#[must_use]
pub fn json_match(ignore: Vec<String>) -> Scorer {
    let keys: BTreeSet<String> = ignore.into_iter().collect();
    against_expected("jsonMatch", move |actual, expected| {
        binary(json(actual, true).is_some_and(|output| {
            equal(&without(&output, &keys), &without(expected, &keys), false)
        }))
    })
}

/// 1 when the output text matches the expected text read as a regular expression, else 0. The
/// pattern is read by the `regex` crate, whose dialect is not ECMAScript's (divergence D-14); a
/// pattern it refuses makes the run not scored (`scorer_failed`).
#[must_use]
pub fn regex_match() -> Scorer {
    against_expected("regexMatch", |actual, expected| {
        match regex::Regex::new(&text(Some(expected))) {
            Ok(pattern) => binary(pattern.is_match(&text(actual))),
            Err(error) => {
                ScoreResult::not_scored(error.to_string()).with_code(NotScoredCode::ScorerFailed)
            }
        }
    })
}

/// The cosine similarity of the output and expected texts on the caller's embedder, floored at 0.
/// A zero vector has no direction, so it is not scored.
#[must_use]
pub fn embedding_similarity(embedder: Arc<dyn EmbeddingPort>) -> Scorer {
    let score: ScoreFn = Arc::new(move |input| {
        let embedder = Arc::clone(&embedder);
        async move {
            let Some(expected) = expected_of(input) else { return Ok(no_expected(input)) };
            let mut request = EmbeddingRequest::default();
            request.values = vec![text(input.result.output.as_ref()), text(Some(expected))];
            let embeddings = match embedder.embed(request).await {
                Ok(response) => response.embeddings,
                Err(error) => {
                    let reason = error.to_string();
                    return Ok(
                        ScoreResult::not_scored(reason).with_code(NotScoredCode::ScorerFailed)
                    );
                }
            };
            let (a, b) = match embeddings.as_slice() {
                [a, b, ..] => (a.as_slice(), b.as_slice()),
                _ => (&[][..], &[][..]),
            };
            let norm = |vector: &[f64]| vector.iter().fold(0.0, |sum, x| sum + x * x).sqrt();
            let lengths = norm(a) * norm(b);
            if lengths == 0.0 {
                let reason = "a text embeds to a zero vector";
                return Ok(ScoreResult::not_scored(reason).with_code(NotScoredCode::NotApplicable));
            }
            let dot =
                a.iter().enumerate().fold(0.0, |sum, (i, x)| sum + x * b.get(i).unwrap_or(&0.0));
            Ok(ScoreResult::scored((dot / lengths).clamp(0.0, 1.0)))
        }
        .boxed()
    });
    named("embeddingSimilarity".to_owned(), score)
}
