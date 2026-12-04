// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Agreement between a judge and humans on nominal labels (ADR 0014, sections 5 and 7). Mapping
//! numeric scores to labels is the caller's choice.

use super::report::check_unique;
use lugos_core::LugosError;

/// One item labelled by the judge and by a human.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LabelPair {
    /// The item's id.
    pub id: String,
    /// The judge's label.
    pub judge: String,
    /// The human's label.
    pub human: String,
}

/// Observed agreement, and Cohen's kappa (`None` when chance agreement is 1).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Agreement {
    /// The share of pairs where judge and human agree.
    pub agreement: f64,
    /// Cohen's kappa.
    pub kappa: Option<f64>,
}

/// Each label's share of `labels`, in first appearance.
#[allow(clippy::cast_precision_loss)] // counts far below 2^53
fn shares<'a>(labels: impl Iterator<Item = &'a str> + Clone) -> Vec<(&'a str, f64)> {
    let total = labels.clone().count() as f64;
    let mut counts: Vec<(&str, f64)> = Vec::new();
    for label in labels {
        match counts.iter_mut().find(|(known, _)| *known == label) {
            Some((_, share)) => *share += 1.0 / total,
            None => counts.push((label, 1.0 / total)),
        }
    }
    counts
}

/// The share of pairs where judge and human agree (p_o), and Cohen's kappa
/// κ = (p_o − p_e) / (1 − p_e), where p_e is the agreement expected by chance from each rater's
/// label shares.
///
/// # Errors
///
/// `config_invalid` for a repeated id, or no pair.
#[allow(clippy::cast_precision_loss)] // counts far below 2^53
pub fn agreement(pairs: &[LabelPair]) -> Result<Agreement, LugosError> {
    if pairs.is_empty() {
        return Err(LugosError::config("agreement needs at least one pair"));
    }
    check_unique("pair", pairs.iter().map(|pair| pair.id.as_str()))?;
    let agreeing = pairs.iter().filter(|pair| pair.judge == pair.human).count();
    let observed = agreeing as f64 / pairs.len() as f64;
    let human = shares(pairs.iter().map(|pair| pair.human.as_str()));
    let mut chance = 0.0;
    for (label, share) in shares(pairs.iter().map(|pair| pair.judge.as_str())) {
        let theirs = human.iter().find(|(known, _)| *known == label).map_or(0.0, |(_, s)| *s);
        chance += share * theirs;
    }
    // Floating sums can land a hair away from 1; a chance agreement of 1 leaves kappa undefined.
    let kappa = ((1.0_f64 - chance).abs() >= 1e-12).then(|| (observed - chance) / (1.0 - chance));
    Ok(Agreement { agreement: observed, kappa })
}
