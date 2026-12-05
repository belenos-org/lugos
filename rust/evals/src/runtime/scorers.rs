// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Scorers and the built-in scorers over the pure score functions (ADR 0004, section 5).

use crate::domain::score::{ScoreResult, ScorerInput, check_name, check_score};
use crate::domain::scorers::{
    AbstainedAccessor, CitedAccessor, Forbidden, score_abstention, score_citations, score_forbidden,
};
use crate::domain::trajectory::{TrajectoryOptions, score_trajectory};
use futures::future::{BoxFuture, FutureExt, ready};
use lugos_core::{LugosError, OutputCheck};
use serde_json::Value;
use std::sync::Arc;

/// What a scorer's `score` returns: its result, or an error that fails the golden set.
pub type ScoreFuture<'a> = BoxFuture<'a, Result<ScoreResult, LugosError>>;

/// The function of a scorer.
pub type ScoreFn = Arc<dyn for<'a> Fn(&'a ScorerInput) -> ScoreFuture<'a> + Send + Sync>;

/// A named scorer: `score` scores one run of a case, or reports it as not scored.
#[derive(Clone)]
pub struct Scorer {
    /// The scorer's name, which keys its column in the report.
    pub name: String,
    score: ScoreFn,
}

impl std::fmt::Debug for Scorer {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Scorer").field("name", &self.name).finish_non_exhaustive()
    }
}

impl Scorer {
    /// Scores one run of a case; a score outside [0, 1] is a `config_invalid` error.
    pub fn score<'a>(&self, input: &'a ScorerInput) -> ScoreFuture<'a> {
        (self.score)(input)
    }
}

/// A scorer named `name` over `score`, its scores checked to be in [0, 1].
pub(crate) fn named(name: String, score: ScoreFn) -> Scorer {
    let checked = name.clone();
    let score: ScoreFn = Arc::new(move |input| {
        let (scored, name) = (score(input), checked.clone());
        async move { check_score(&name, scored.await?) }.boxed()
    });
    Scorer { name, score }
}

/// A built-in scorer over a synchronous score function.
pub(crate) fn built_in(
    name: &'static str,
    score: impl Fn(&ScorerInput) -> ScoreResult + Send + Sync + 'static,
) -> Scorer {
    named(name.to_owned(), Arc::new(move |input| ready(Ok(score(input))).boxed()))
}

/// Defines a scorer from its name and score function; a score outside [0, 1] is a
/// `config_invalid` error when it scores. A score function's error other than `config_invalid`
/// makes the run not scored (`scorer_failed`) in a golden set.
///
/// # Errors
///
/// `config_invalid` for an empty name.
pub fn define_scorer<F>(name: impl Into<String>, score: F) -> Result<Scorer, LugosError>
where
    F: for<'a> Fn(&'a ScorerInput) -> ScoreFuture<'a> + Send + Sync + 'static,
{
    Ok(named(check_name(&name.into())?, Arc::new(score)))
}

/// Scores 1 when the run's output (JSON `null` when it has none) passes `check`, else 0.
#[must_use]
pub fn schema_valid(check: OutputCheck) -> Scorer {
    let score: ScoreFn = Arc::new(move |input| {
        let checked = check(input.result.output.clone().unwrap_or(Value::Null));
        async move {
            Ok(match checked.await {
                Ok(verdict) => ScoreResult::scored(if verdict.is_ok() { 1.0 } else { 0.0 }),
                Err(error) => ScoreResult::not_scored(error.to_string())
                    .with_code(crate::domain::score::NotScoredCode::ScorerFailed),
            })
        }
        .boxed()
    });
    named("schemaValid".to_owned(), score)
}

/// Scores 1 when the run's tool calls match the case's expected trajectory, else 0; a case with
/// no expected trajectory is not scored (`not_applicable`).
#[must_use]
pub fn trajectory_match(options: TrajectoryOptions) -> Scorer {
    built_in("trajectoryMatch", move |input| score_trajectory(input, &options))
}

/// Scores 1 when the caller's `abstained(run)` matches the case's `should_abstain`, else 0; an
/// unlabelled case is not scored.
#[must_use]
pub fn abstained_correctly(abstained: AbstainedAccessor) -> Scorer {
    built_in("abstainedCorrectly", move |input| score_abstention(input, &abstained))
}

/// What [`citations_in_context`] reads: the ids an answer cites and, when given, the one
/// retrieval tool whose results count.
#[derive(Clone)]
#[non_exhaustive]
pub struct CitationsOptions {
    /// The ids the answer cites.
    pub cited: CitedAccessor,
    /// The retrieval tool; without it, any result in the citation shape counts.
    pub tool: Option<String>,
}

impl CitationsOptions {
    /// Options reading cited ids with `cited`, from any retrieval tool.
    #[must_use]
    pub fn new(cited: CitedAccessor) -> Self {
        Self { cited, tool: None }
    }
}

/// Scores the share of distinct cited passage ids retrieved in the run, from `tool` or any
/// retrieval tool; an answer citing nothing is not scored.
#[must_use]
pub fn citations_in_context(options: CitationsOptions) -> Scorer {
    built_in("citationsInContext", move |input| {
        score_citations(input, &options.cited, options.tool.as_deref())
    })
}

/// What [`no_forbidden_source`] checks: the forbidden passages and, for a list of ids, the ids an
/// answer cites; `tool` restricts retrieval to one tool.
#[derive(Clone)]
#[non_exhaustive]
pub struct ForbiddenSourceOptions {
    /// The forbidden passages.
    pub forbidden: Forbidden,
    /// The ids the answer cites, checked against a list of forbidden ids.
    pub cited: Option<CitedAccessor>,
    /// The retrieval tool; without it, any result in the citation shape counts.
    pub tool: Option<String>,
}

impl ForbiddenSourceOptions {
    /// Options forbidding `forbidden`, with no cited accessor, from any retrieval tool.
    #[must_use]
    pub fn new(forbidden: Forbidden) -> Self {
        Self { forbidden, cited: None, tool: None }
    }
}

/// Scores 1 when no retrieved passage, and no cited id, is forbidden; a truncated or malformed
/// retrieval result makes the run not scored.
///
/// # Errors
///
/// `config_invalid` for a predicate with a cited accessor: a cited id alone is not a passage, so
/// a predicate could never judge it (lugos-qo5); list the ids to forbid citations too.
pub fn no_forbidden_source(options: ForbiddenSourceOptions) -> Result<Scorer, LugosError> {
    if matches!(options.forbidden, Forbidden::Predicate(_)) && options.cited.is_some() {
        return Err(LugosError::config(
            "noForbiddenSource: cited is checked against a list of forbidden ids, not a predicate; list the ids to forbid citations too",
        ));
    }
    Ok(built_in("noForbiddenSource", move |input| {
        score_forbidden(input, &options.forbidden, options.cited.as_ref(), options.tool.as_deref())
    }))
}
