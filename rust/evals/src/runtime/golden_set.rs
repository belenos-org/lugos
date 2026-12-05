// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Runs a golden set and reports its scores (ADR 0004, section 5; ADR 0014, section 7).

use super::scorers::Scorer;
use crate::domain::report::{
    CaseScores, GoldenSetReport, SuiteStats, TrialScores, TrialStats, build_report, check_unique,
};
use crate::domain::score::{
    EvalCase, NotScoredCode, ScoreResult, ScorerInput, check_name, check_score,
};
use crate::domain::stats::{suite_stats, trial_stats};
use futures::future::{BoxFuture, FutureExt};
use futures::stream::{BoxStream, FuturesUnordered, StreamExt};
use lugos_core::{AgentEvent, ErrorCode, LugosError};
use std::collections::BTreeMap;
use std::sync::Arc;

/// The events of one run, as `run_golden_set` reads them: a run handle, or recorded events.
pub type RunEvents = BoxStream<'static, AgentEvent>;

/// How a golden set runs a case: its events for one trial, or the error that fails the set.
pub type RunFn = Arc<dyn Fn(&EvalCase, u64) -> Result<RunEvents, LugosError> + Send + Sync>;

/// What a summary scorer receives for each run: the scorer input and the run's scores.
#[derive(Debug, Clone, PartialEq)]
pub struct SummaryInput {
    /// The case and its run.
    pub run: ScorerInput,
    /// The run's scores, by scorer name.
    pub scores: BTreeMap<String, ScoreResult>,
}

/// The function of a summary scorer.
pub type SummaryFn = Arc<
    dyn for<'a> Fn(&'a [SummaryInput]) -> BoxFuture<'a, Result<ScoreResult, LugosError>>
        + Send
        + Sync,
>;

/// A named scorer over every run of a golden set, in case then trial order.
#[derive(Clone)]
pub struct SummaryScorer {
    /// The summary's name, which keys it in `GoldenSetReport::summaries`.
    pub name: String,
    score: SummaryFn,
}

/// Defines a summary scorer; a score outside [0, 1] is a `config_invalid` error.
///
/// # Errors
///
/// `config_invalid` for an empty name.
pub fn define_summary_scorer<F>(
    name: impl Into<String>,
    score: F,
) -> Result<SummaryScorer, LugosError>
where
    F: for<'a> Fn(&'a [SummaryInput]) -> BoxFuture<'a, Result<ScoreResult, LugosError>>
        + Send
        + Sync
        + 'static,
{
    let name = check_name(&name.into())?;
    let checked = name.clone();
    let score: SummaryFn = Arc::new(move |runs| {
        let scored = score(runs);
        let name = checked.clone();
        async move { check_score(&name, scored.await?) }.boxed()
    });
    Ok(SummaryScorer { name, score })
}

/// A golden set: its cases, how to run one, its scorers and summary scorers.
#[derive(Clone)]
#[non_exhaustive]
pub struct GoldenSet {
    /// The cases, with distinct ids.
    pub cases: Vec<EvalCase>,
    /// Runs a case for a trial.
    pub run: RunFn,
    /// The scorers, with distinct names.
    pub scorers: Vec<Scorer>,
    /// The summary scorers; with `Some`, the report has `summaries`.
    pub summary_scorers: Option<Vec<SummaryScorer>>,
    /// The runs of each case (default 1); with `Some`, the report has `suite`.
    pub trials: Option<u64>,
    /// The score a trial passes at (default 1); with `Some`, the report has `suite`.
    pub pass_at: Option<f64>,
    /// The most runs and scorings in flight (default 1).
    pub concurrency: usize,
    /// Whether the report copies each run's id.
    pub run_ids: bool,
}

impl GoldenSet {
    /// A golden set of `cases`, run by `run` and scored by `scorers`, with the default options.
    pub fn new(
        cases: Vec<EvalCase>,
        run: impl Fn(&EvalCase, u64) -> Result<RunEvents, LugosError> + Send + Sync + 'static,
        scorers: Vec<Scorer>,
    ) -> Self {
        Self {
            cases,
            run: Arc::new(run),
            scorers,
            summary_scorers: None,
            trials: None,
            pass_at: None,
            concurrency: 1,
            run_ids: false,
        }
    }
}

/// Runs each case of `set`, folds each run's result from its events and scores it.
///
/// # Errors
///
/// `config_invalid` before any run for repeated case ids or scorer names and invalid options.
pub async fn run_golden_set(set: &GoldenSet) -> Result<GoldenSetReport, LugosError> {
    let names: Vec<String> = set.scorers.iter().map(|scorer| scorer.name.clone()).collect();
    let summaries = set.summary_scorers.as_deref().unwrap_or_default();
    let summary_names = summaries.iter().map(|summary| summary.name.as_str());
    check_unique("scorer", names.iter().map(String::as_str).chain(summary_names))?;
    check_unique("case", set.cases.iter().map(|case| case.id.as_str()))?;
    let (trials, width) = (set.trials.unwrap_or(1), set.concurrency);
    if let Some(what) =
        [(trials, "trials"), (width as u64, "concurrency")].iter().find(|(n, _)| *n < 1)
    {
        let message = format!("{} must be an integer of at least 1, not 0", what.1);
        return Err(LugosError::config(message));
    }
    let pass_at = set.pass_at.unwrap_or(1.0);
    if !(0.0..=1.0).contains(&pass_at) {
        let message = format!("passAt {} is outside [0, 1]", crate::domain::json::number(pass_at));
        return Err(LugosError::config(message));
    }
    let per_case = usize::try_from(trials).unwrap_or(usize::MAX);
    let runs = pool(set, per_case, width).await?;

    let mut suite: BTreeMap<String, Vec<TrialStats>> = BTreeMap::new();
    let results = set.cases.iter().zip(runs.chunks(per_case)).map(|(case, own)| {
        let mut scores = BTreeMap::new();
        let mut stats = BTreeMap::new();
        for name in &names {
            let scored: Vec<f64> =
                own.iter().filter_map(|run| run.scores.get(name)?.score()).collect();
            let each = trial_stats(&scored, pass_at);
            suite.entry(name.clone()).or_default().push(each.clone());
            // The case mean, or when no trial was scored the last trial's result.
            let score = match each.mean {
                Some(mean) => ScoreResult::scored(mean),
                None => {
                    own.last().and_then(|run| run.scores.get(name).cloned()).unwrap_or_else(|| {
                        ScoreResult::not_scored("no trial").with_code(NotScoredCode::NotApplicable)
                    })
                }
            };
            scores.insert(name.clone(), score);
            stats.insert(name.clone(), each);
        }
        match own {
            [only] if trials == 1 => CaseScores {
                case_id: case.id.clone(),
                run_id: only.run_id.clone(),
                scores: only.scores.clone(),
                ..CaseScores::default()
            },
            _ => CaseScores {
                case_id: case.id.clone(),
                run_id: None,
                scores,
                trials: Some(
                    own.iter()
                        .map(|run| TrialScores {
                            run_id: run.run_id.clone(),
                            scores: run.scores.clone(),
                        })
                        .collect(),
                ),
                stats: Some(stats),
            },
        }
    });
    let mut report = build_report(&names, results.collect());
    if set.summary_scorers.is_some() {
        let inputs: Vec<SummaryInput> = runs
            .into_iter()
            .map(|run| SummaryInput { run: run.input, scores: run.scores })
            .collect();
        let mut summarized = BTreeMap::new();
        for summary in summaries {
            summarized.insert(summary.name.clone(), safely((summary.score)(&inputs).await)?);
        }
        report.summaries = Some(summarized);
    }
    if set.trials.is_some() || set.pass_at.is_some() {
        let stats = |name: &String| suite.get(name).map_or(&[][..], Vec::as_slice);
        let by_scorer: BTreeMap<String, SuiteStats> =
            names.iter().map(|name| (name.clone(), suite_stats(stats(name), trials))).collect();
        report.suite = Some(by_scorer);
    }
    Ok(report)
}

/// One run of a case: its scorer input, its scores and, with `run_ids`, its id.
struct Run {
    input: ScorerInput,
    scores: BTreeMap<String, ScoreResult>,
    run_id: Option<String>,
}

/// A scorer that fails with an error other than `config_invalid` gives `scorer_failed`.
fn safely(scored: Result<ScoreResult, LugosError>) -> Result<ScoreResult, LugosError> {
    match scored {
        Err(error) if error.code != ErrorCode::ConfigInvalid => {
            Ok(ScoreResult::not_scored(error.message).with_code(NotScoredCode::ScorerFailed))
        }
        other => other,
    }
}

/// Runs and scores the run of index `index` (case `index / per_case`, trial `index % per_case`).
async fn run_one(
    set: &GoldenSet,
    per_case: usize,
    index: usize,
) -> Result<(usize, Run), LugosError> {
    let case = &set.cases[index / per_case];
    let trial = u64::try_from(index % per_case).unwrap_or_default();
    let events: Vec<AgentEvent> = (set.run)(case, trial)?.collect().await;
    let input = ScorerInput::new(case.clone(), events);
    let mut scores = BTreeMap::new();
    for scorer in &set.scorers {
        scores.insert(scorer.name.clone(), safely(scorer.score(&input).await)?);
    }
    let run_id = input.events.iter().find_map(|event| match event {
        AgentEvent::RunStarted { run_id, .. } if set.run_ids => Some(run_id.clone()),
        _ => None,
    });
    Ok((index, Run { input, scores, run_id }))
}

/// Runs every run, at most `width` at once; the first failure is returned once the work in flight
/// has settled, and no new work starts after it. Runs are kept by index, so the result is the same
/// for every `width`.
async fn pool(set: &GoldenSet, per_case: usize, width: usize) -> Result<Vec<Run>, LugosError> {
    let total = set.cases.len() * per_case;
    let mut runs: Vec<Option<Run>> = (0..total).map(|_| None).collect();
    let mut in_flight = FuturesUnordered::new();
    let (mut next, mut failure) = (0, None);
    loop {
        while failure.is_none() && next < total && in_flight.len() < width {
            in_flight.push(run_one(set, per_case, next));
            next += 1;
        }
        match in_flight.next().await {
            Some(Ok((index, run))) => runs[index] = Some(run),
            Some(Err(error)) => {
                failure.get_or_insert(error);
            }
            None => break,
        }
    }
    match failure {
        Some(error) => Err(error),
        None => Ok(runs.into_iter().flatten().collect()),
    }
}
