// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The JSON report of a golden set (ADR 0004, section 5; ADR 0014, section 7).

use super::score::ScoreResult;
use lugos_core::LugosError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The scores of one case, keyed by scorer name.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseScores {
    /// The case's id.
    pub case_id: String,
    /// The run's id, with `runIds`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// The scores, by scorer name; with trials, the case means.
    pub scores: BTreeMap<String, ScoreResult>,
    /// The scores of each trial, with trials.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trials: Option<Vec<TrialScores>>,
    /// The statistics of each scorer over the trials, with trials.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<BTreeMap<String, TrialStats>>,
}

/// The scores of one trial of a case.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialScores {
    /// The run's id, with `runIds`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// The scores, by scorer name.
    pub scores: BTreeMap<String, ScoreResult>,
}

/// One scorer over the trials of a case (ADR 0014, section 7).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct TrialStats {
    /// The scored trials.
    pub n: u64,
    /// The scored trials that passed.
    pub passes: u64,
    /// The mean score, or `None` with no scored trial.
    pub mean: Option<f64>,
    /// The sample variance, or `None` below two scored trials.
    pub variance: Option<f64>,
    /// Whether some trials passed and others failed.
    pub flaky: bool,
}

/// One scorer over the suite: `pass_at_k[k − 1]` and `pass_hat_k[k − 1]` for k = 1 … trials.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuiteStats {
    /// The mean of the case means, or `None` with no scored case.
    pub mean: Option<f64>,
    /// The standard error of that mean, or `None` below two scored cases.
    pub standard_error: Option<f64>,
    /// The Wilson interval at 95 %, with one trial per case only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wilson: Option<[f64; 2]>,
    /// pass@k, `None` when no case has k scored trials.
    pub pass_at_k: Vec<Option<f64>>,
    /// pass^k, `None` when no case has k scored trials.
    pub pass_hat_k: Vec<Option<f64>>,
}

/// One scorer over the set: the mean of its scored cases (`None` when none), and the counts.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScorerSummary {
    /// The mean over scored cases.
    pub mean: Option<f64>,
    /// The scored cases.
    pub scored: u64,
    /// The cases not scored, never counted as 0.
    pub not_scored: u64,
}

/// The JSON report of a golden set. Unscored cases are counted apart, never as 0.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct GoldenSetReport {
    /// The number of cases.
    pub cases: u64,
    /// Each scorer's summary, by name.
    pub scorers: BTreeMap<String, ScorerSummary>,
    /// One row per case, in case order.
    pub results: Vec<CaseScores>,
    /// The summary scorers' results, when the set has some.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summaries: Option<BTreeMap<String, ScoreResult>>,
    /// The suite statistics, when the set ran with trials.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suite: Option<BTreeMap<String, SuiteStats>>,
}

#[allow(clippy::cast_precision_loss)] // counts far below 2^53
fn summarize(results: &[CaseScores], scorer: &str) -> ScorerSummary {
    let scores: Vec<f64> =
        results.iter().filter_map(|result| result.scores.get(scorer)?.score()).collect();
    let total = scores.iter().fold(0.0, |sum, score| sum + score);
    ScorerSummary {
        mean: (!scores.is_empty()).then(|| total / scores.len() as f64),
        scored: scores.len() as u64,
        not_scored: (results.len() - scores.len()) as u64,
    }
}

/// Builds the report of `results`, scored by the scorers named `scorers`.
#[allow(dead_code)] // `run_golden_set` (M15 T21c2) calls it
pub(crate) fn build_report(scorers: &[String], results: Vec<CaseScores>) -> GoldenSetReport {
    GoldenSetReport {
        cases: results.len() as u64,
        scorers: scorers.iter().map(|name| (name.clone(), summarize(&results, name))).collect(),
        results,
        summaries: None,
        suite: None,
    }
}

/// Fails on a repeated name, which would merge two columns of the report.
pub(crate) fn check_unique<'a>(
    what: &str,
    names: impl IntoIterator<Item = &'a str>,
) -> Result<(), LugosError> {
    let mut seen = std::collections::HashSet::new();
    for name in names {
        if !seen.insert(name) {
            return Err(LugosError::config(format!("{what} {name} appears twice")));
        }
    }
    Ok(())
}

/// The entries of `record` sorted by key in UTF-16 code-unit order, as the reference sorts them.
pub(crate) fn by_name<T>(record: &BTreeMap<String, T>) -> Vec<(&String, &T)> {
    let mut entries: Vec<(&String, &T)> = record.iter().collect();
    entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
    entries
}
