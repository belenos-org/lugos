// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Checks a golden-set report against minimum means (ADR 0007, section 5). It returns values:
//! failing a CI job on them is the caller's script.

use super::report::{GoldenSetReport, by_name};
use lugos_core::LugosError;
use std::collections::BTreeMap;

/// One scorer's threshold check: its mean over scored cases, the minimum, and whether the mean
/// reaches it. A scorer with no scored case has `mean: None`, fails, and gives its `reason`.
#[derive(Debug, Clone, PartialEq)]
pub struct ThresholdCheck {
    /// The scorer's name.
    pub scorer: String,
    /// The minimum mean.
    pub minimum: f64,
    /// The scorer's mean over its scored cases, `None` when it has none.
    pub mean: Option<f64>,
    /// Whether the mean reaches the minimum; never with no mean.
    pub passed: bool,
    /// Why a check without a mean failed: `no scored case`.
    pub reason: Option<String>,
}

/// Checks each `{ scorer: minimum }` against the report's means, sorted by scorer name in UTF-16
/// code-unit order. Not-scored cases never count as 0; a summary scorer's score is its mean.
///
/// # Errors
///
/// `config_invalid` for a threshold naming a scorer the report lacks.
pub fn check_thresholds(
    report: &GoldenSetReport,
    thresholds: &BTreeMap<String, f64>,
) -> Result<Vec<ThresholdCheck>, LugosError> {
    // Summary scorers share the scorers' key space: their score is their mean.
    let mut means: BTreeMap<&str, Option<f64>> =
        report.scorers.iter().map(|(name, summary)| (name.as_str(), summary.mean)).collect();
    for (name, result) in report.summaries.iter().flatten() {
        means.insert(name, result.score());
    }
    by_name(thresholds)
        .into_iter()
        .map(|(scorer, minimum)| {
            let Some(mean) = means.get(scorer.as_str()) else {
                return Err(LugosError::config(format!("threshold for unknown scorer {scorer}")));
            };
            let passed = mean.is_some_and(|mean| mean >= *minimum);
            let reason = mean.is_none().then(|| "no scored case".to_owned());
            Ok(ThresholdCheck {
                scorer: scorer.clone(),
                minimum: *minimum,
                mean: *mean,
                passed,
                reason,
            })
        })
        .collect()
}
