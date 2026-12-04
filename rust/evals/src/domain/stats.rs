// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Statistics over trials (ADR 0014, section 7): per case, then over the suite. Not-scored trials
//! are left out of n, never counted as 0. Sums run left to right, as the reference's.
#![allow(dead_code)] // `run_golden_set` (M15 T21c2) calls them
#![allow(clippy::cast_precision_loss)] // counts far below 2^53

use super::report::{SuiteStats, TrialStats};

const Z: f64 = 1.959_964;

fn mean(values: &[f64]) -> f64 {
    values.iter().fold(0.0, |sum, value| sum + value) / values.len() as f64
}

/// The sample variance (n − 1), or `None` below two values.
fn variance(values: &[f64]) -> Option<f64> {
    if values.len() < 2 {
        return None;
    }
    let centre = mean(values);
    let squares = values.iter().fold(0.0, |sum, value| sum + (value - centre) * (value - centre));
    Some(squares / (values.len() - 1) as f64)
}

/// One scorer over the scored trials of a case; a trial passes at a score ≥ `pass_at`.
pub(crate) fn trial_stats(scores: &[f64], pass_at: f64) -> TrialStats {
    let n = scores.len() as u64;
    let passes = scores.iter().filter(|score| **score >= pass_at).count() as u64;
    TrialStats {
        n,
        passes,
        mean: (n > 0).then(|| mean(scores)),
        variance: variance(scores),
        flaky: passes > 0 && passes < n,
    }
}

/// pass@k of one case: 1 − Π_{i=n−c+1..n} (1 − k/i) (Chen et al., 2021).
fn pass_at(n: u64, c: u64, k: u64) -> f64 {
    let miss_all = ((n + 1 - c)..=n).fold(1.0, |product, i| product * (1.0 - k as f64 / i as f64));
    1.0 - miss_all
}

/// pass^k of one case: C(c, k) / C(n, k), the chance that k trials drawn all pass (Yao, 2024).
fn pass_hat(n: u64, c: u64, k: u64) -> f64 {
    (0..k).fold(1.0, |ratio, i| ratio * (c.saturating_sub(i) as f64) / (n - i) as f64)
}

/// The Wilson score interval at 95 % of `passes` out of `n`.
fn wilson(passes: usize, n: usize) -> [f64; 2] {
    let (passes, n) = (passes as f64, n as f64);
    let share = passes / n;
    let z2 = Z * Z;
    let centre = (share + z2 / (2.0 * n)) / (1.0 + z2 / n);
    let half = (Z / (1.0 + z2 / n)) * ((share * (1.0 - share)) / n + z2 / (4.0 * n * n)).sqrt();
    [centre - half, centre + half]
}

/// One scorer over the suite, from each case's trial statistics. The mean and standard error are
/// over case means (trials averaged first); the Wilson interval only with one trial per case.
pub(crate) fn suite_stats(cases: &[TrialStats], trials: u64) -> SuiteStats {
    let scored: Vec<&TrialStats> = cases.iter().filter(|stats| stats.n > 0).collect();
    let means: Vec<f64> = scored.iter().filter_map(|stats| stats.mean).collect();
    let spread = variance(&means);
    let by_k = |formula: fn(u64, u64, u64) -> f64| {
        (1..=trials)
            .map(|k| {
                let eligible: Vec<f64> = cases
                    .iter()
                    .filter(|stats| stats.n >= k)
                    .map(|stats| formula(stats.n, stats.passes, k))
                    .collect();
                (!eligible.is_empty()).then(|| mean(&eligible))
            })
            .collect()
    };
    let passing = scored.iter().filter(|stats| stats.passes > 0).count();
    SuiteStats {
        mean: (!means.is_empty()).then(|| mean(&means)),
        standard_error: spread.map(|spread| (spread / means.len() as f64).sqrt()),
        wilson: (trials == 1 && !scored.is_empty()).then(|| wilson(passing, scored.len())),
        pass_at_k: by_k(pass_at),
        pass_hat_k: by_k(pass_hat),
    }
}
