// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Comparing two golden-set reports (ADR 0014, section 8): cases paired by id and scorers by name,
//! an exact sign test, and a bootstrap interval only with the caller's randomness.

use super::json::to_fixed;
use super::markdown::cell;
use super::report::{GoldenSetReport, by_name};
use lugos_core::LugosError;
use std::collections::BTreeMap;

/// One scorer over the cases scored in both reports: the mean difference (candidate − base), the
/// cases improved and regressed, the two-sided sign-test p-value and, on request, an interval.
#[derive(Debug, Clone, PartialEq)]
pub struct ScorerComparison {
    /// The cases scored in both reports.
    pub pairs: u64,
    /// The mean of the differences, `None` with no pair.
    pub mean_difference: Option<f64>,
    /// The cases whose score rose, in base order.
    pub improved: Vec<String>,
    /// The cases whose score fell, in base order.
    pub regressed: Vec<String>,
    /// The two-sided sign-test p-value.
    pub sign_test_p: f64,
    /// The bootstrap interval of the mean difference, with `random` and `resamples`.
    pub interval: Option<[f64; 2]>,
}

/// Ids or names found in the base report only, and in the candidate only.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Unpaired {
    /// Found in the base report only.
    pub base: Vec<String>,
    /// Found in the candidate report only.
    pub candidate: Vec<String>,
}

/// The case ids and scorer names found in one report only.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct UnpairedIds {
    /// Case ids.
    pub cases: Unpaired,
    /// Scorer names.
    pub scorers: Unpaired,
}

/// The comparison per scorer, and what is found in one report only.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ReportComparison {
    /// Each scorer found in both reports, by name.
    pub scorers: BTreeMap<String, ScorerComparison>,
    /// What is found in one report only.
    pub unpaired: UnpairedIds,
}

/// The caller's random source, values in [0, 1).
pub type RandomSource = Box<dyn FnMut() -> f64 + Send>;

/// `random` gives, with `resamples`, a bootstrap interval at `level` (default 0.95).
#[derive(Default)]
#[non_exhaustive]
pub struct CompareOptions {
    /// The caller's randomness.
    pub random: Option<RandomSource>,
    /// The bootstrap resamples (default 1).
    pub resamples: Option<u64>,
    /// The interval's level, in (0, 1).
    pub level: Option<f64>,
}

#[allow(clippy::cast_precision_loss)] // counts far below 2^53
fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

/// p = min(1, 2 · Σ_{i ≤ min(m+, m−)} C(m, i) / 2^m), and 1 with no discordant case. The terms
/// are summed in log space: 0.5^m underflows to 0 past m = 1,074.
#[allow(clippy::cast_precision_loss)] // counts far below 2^53
fn sign_test(up: usize, down: usize) -> f64 {
    let m = up + down;
    if m == 0 {
        return 1.0;
    }
    let mut log = -(m as f64) * std::f64::consts::LN_2;
    let mut tail = 0.0;
    for i in 0..=up.min(down) {
        tail += log.exp();
        log += ((m - i) as f64 / (i + 1) as f64).ln();
    }
    (2.0 * tail).min(1.0)
}

/// The nearest-rank percentile interval of `resamples` bootstrap means of `differences`.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
fn bootstrap(
    differences: &[f64],
    random: &mut RandomSource,
    resamples: u64,
    level: f64,
) -> Result<[f64; 2], LugosError> {
    let mut means = Vec::new();
    for _ in 0..resamples {
        let mut drawn = Vec::with_capacity(differences.len());
        for _ in differences {
            let r = random();
            if !(0.0..1.0).contains(&r) {
                let r = super::json::number(r);
                return Err(LugosError::config(format!("random returned {r}, outside [0, 1)")));
            }
            let index = (r * differences.len() as f64).floor() as usize;
            drawn.push(differences.get(index).copied().unwrap_or(0.0));
        }
        means.push(mean(&drawn));
    }
    means.sort_by(f64::total_cmp);
    let rank = |share: f64| {
        let rank = ((resamples as f64 * share).ceil() as u64).clamp(1, resamples);
        means.get(usize::try_from(rank - 1).unwrap_or(0)).copied().unwrap_or(0.0)
    };
    Ok([rank((1.0 - level) / 2.0), rank((1.0 + level) / 2.0)])
}

/// The keys of `base` missing from `candidate`, and the other way round, each in its order.
fn sides(base: &[&str], candidate: &[&str]) -> Unpaired {
    let only = |these: &[&str], those: &[&str]| {
        these.iter().filter(|key| !those.contains(key)).map(|key| (*key).to_owned()).collect()
    };
    Unpaired { base: only(base, candidate), candidate: only(candidate, base) }
}

/// The scorer names of a report, in their first appearance.
fn names(report: &GoldenSetReport) -> Vec<&str> {
    let mut names: Vec<&str> = Vec::new();
    for result in &report.results {
        for name in result.scores.keys() {
            if !names.contains(&name.as_str()) {
                names.push(name);
            }
        }
    }
    names
}

/// Compares `candidate` with `base`; with trials, the case scores are the case means.
///
/// # Errors
///
/// `config_invalid` for `resamples` 0, a `level` outside (0, 1), or `random` returning a value
/// outside [0, 1).
pub fn compare_reports(
    base: &GoldenSetReport,
    candidate: &GoldenSetReport,
    options: CompareOptions,
) -> Result<ReportComparison, LugosError> {
    let CompareOptions { mut random, resamples: asked, level } = options;
    let (resamples, level) = (asked.unwrap_or(1), level.unwrap_or(0.95));
    if resamples < 1 || !(level > 0.0 && level < 1.0) {
        return Err(LugosError::config("resamples must be a positive integer and level in (0, 1)"));
    }
    let theirs: BTreeMap<&str, _> =
        candidate.results.iter().map(|result| (result.case_id.as_str(), &result.scores)).collect();
    let (base_names, candidate_names) = (names(base), names(candidate));
    let mut shared: Vec<&str> =
        base_names.iter().filter(|name| candidate_names.contains(name)).copied().collect();
    shared.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut scorers = BTreeMap::new();
    for scorer in shared {
        let (mut differences, mut improved, mut regressed) = (Vec::new(), Vec::new(), Vec::new());
        for result in &base.results {
            let before = result.scores.get(scorer).and_then(|s| s.score());
            let after = theirs.get(result.case_id.as_str()).and_then(|s| s.get(scorer));
            let (Some(before), Some(after)) = (before, after.and_then(|s| s.score())) else {
                continue;
            };
            let difference = after - before;
            differences.push(difference);
            if difference > 0.0 {
                improved.push(result.case_id.clone());
            }
            if difference < 0.0 {
                regressed.push(result.case_id.clone());
            }
        }
        let interval = match (&mut random, asked) {
            (Some(random), Some(_)) if !differences.is_empty() => {
                Some(bootstrap(&differences, random, resamples, level)?)
            }
            _ => None,
        };
        let comparison = ScorerComparison {
            pairs: differences.len() as u64,
            mean_difference: (!differences.is_empty()).then(|| mean(&differences)),
            sign_test_p: sign_test(improved.len(), regressed.len()),
            improved,
            regressed,
            interval,
        };
        scorers.insert(scorer.to_owned(), comparison);
    }
    let base_ids: Vec<&str> = base.results.iter().map(|r| r.case_id.as_str()).collect();
    let candidate_ids: Vec<&str> = candidate.results.iter().map(|r| r.case_id.as_str()).collect();
    let unpaired = UnpairedIds {
        cases: sides(&base_ids, &candidate_ids),
        scorers: sides(&base_names, &candidate_names),
    };
    Ok(ReportComparison { scorers, unpaired })
}

fn decimals(value: Option<f64>, digits: usize) -> String {
    value.map_or_else(|| "—".to_owned(), |value| to_fixed(value, digits))
}

/// Renders a comparison as Markdown: one row per scorer, sorted by name, then the unpaired ids.
#[must_use]
pub fn format_comparison(comparison: &ReportComparison) -> String {
    let mut lines = vec![
        "# Report comparison".to_owned(),
        String::new(),
        "| Scorer | Pairs | Mean difference | Improved | Regressed | Sign test p | Interval |"
            .to_owned(),
        "| --- | ---: | ---: | ---: | ---: | ---: | --- |".to_owned(),
    ];
    for (name, c) in by_name(&comparison.scorers) {
        let interval = c.interval.map_or_else(
            || "—".to_owned(),
            |[low, high]| format!("[{}, {}]", to_fixed(low, 3), to_fixed(high, 3)),
        );
        let cells = [
            cell(name),
            c.pairs.to_string(),
            decimals(c.mean_difference, 3),
            c.improved.len().to_string(),
            c.regressed.len().to_string(),
            to_fixed(c.sign_test_p, 4),
            interval,
        ];
        lines.push(format!("| {} |", cells.join(" | ")));
    }
    lines.push(String::new());
    for (what, unpaired) in
        [("cases", &comparison.unpaired.cases), ("scorers", &comparison.unpaired.scorers)]
    {
        let list = |ids: &[String]| if ids.is_empty() { "none".to_owned() } else { ids.join(", ") };
        let (base, candidate) = (list(&unpaired.base), list(&unpaired.candidate));
        lines.push(format!("Unpaired {what}: base {base}; candidate {candidate}."));
    }
    lines.push(String::new());
    lines.join("\n")
}
