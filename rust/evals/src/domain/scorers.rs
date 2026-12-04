// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The deterministic score functions of the built-in scorers (ADR 0004, section 5).

use super::passages::{Passage, retrieved_passages};
use super::score::{ScoreResult, ScoredRun, ScorerInput};
use lugos_core::RunResult;
use std::sync::Arc;

/// Reads the passage ids an answer cites; the answer's format is the application's.
pub type CitedAccessor = Arc<dyn Fn(&RunResult) -> Vec<String> + Send + Sync>;

/// Whether a run abstained; what abstaining means is the application's decision.
pub type AbstainedAccessor = Arc<dyn Fn(ScoredRun<'_>) -> bool + Send + Sync>;

/// A predicate on a retrieved passage.
pub type PassagePredicate = Arc<dyn Fn(&Passage) -> bool + Send + Sync>;

/// Forbidden passage ids, or a predicate on a retrieved passage.
#[derive(Clone)]
pub enum Forbidden {
    /// These ids, retrieved or cited.
    Ids(Vec<String>),
    /// The retrieved passages this predicate holds for.
    Predicate(PassagePredicate),
}

fn binary(passed: bool) -> ScoreResult {
    ScoreResult::scored(if passed { 1.0 } else { 0.0 })
}

/// 1 when the observed abstention matches the case's `should_abstain`; unlabelled cases are not
/// scored.
pub(crate) fn score_abstention(input: &ScorerInput, abstained: &AbstainedAccessor) -> ScoreResult {
    let Some(expected) = input.case.should_abstain else {
        return ScoreResult::not_scored(format!(
            "case {} has no shouldAbstain label",
            input.case.id
        ));
    };
    binary(abstained(input.run()) == expected)
}

/// The share of distinct cited ids that were retrieved in the run.
#[allow(clippy::cast_precision_loss)] // counts far below 2^53
pub(crate) fn score_citations(
    input: &ScorerInput,
    cited: &CitedAccessor,
    tool: Option<&str>,
) -> ScoreResult {
    let mut ids: Vec<String> = Vec::new();
    for id in cited(&input.result) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if ids.is_empty() {
        return ScoreResult::not_scored("the answer cites no passage");
    }
    match retrieved_passages(&input.events, tool) {
        Err(reason) => ScoreResult::not_scored(reason),
        Ok(passages) => {
            let known = ids.iter().filter(|id| passages.iter().any(|p| &p.id == *id)).count();
            ScoreResult::scored(known as f64 / ids.len() as f64)
        }
    }
}

/// 1 when no retrieved passage, and no cited id, is forbidden.
pub(crate) fn score_forbidden(
    input: &ScorerInput,
    forbidden: &Forbidden,
    cited: Option<&CitedAccessor>,
    tool: Option<&str>,
) -> ScoreResult {
    let passages = match retrieved_passages(&input.events, tool) {
        Err(reason) => return ScoreResult::not_scored(reason),
        Ok(passages) => passages,
    };
    let cited_ids = cited.map(|cited| cited(&input.result)).unwrap_or_default();
    let passed = match forbidden {
        Forbidden::Predicate(predicate) => !passages.iter().any(|passage| predicate(passage)),
        Forbidden::Ids(ids) => {
            !passages.iter().any(|passage| ids.contains(&passage.id))
                && !cited_ids.iter().any(|id| ids.contains(id))
        }
    };
    binary(passed)
}
