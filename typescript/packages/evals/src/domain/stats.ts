// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Statistics over trials (ADR 0014, section 7): per case, then over the suite. Not-scored trials
// are left out of n, never counted as 0.
import type { SuiteStats, TrialStats } from './report.ts'

const Z = 1.959964

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** The sample variance (n − 1), or `null` below two values. */
function variance(values: readonly number[]): number | null {
  if (values.length < 2) return null
  const centre = mean(values)
  return values.reduce((sum, value) => sum + (value - centre) ** 2, 0) / (values.length - 1)
}

/** One scorer over the scored trials of a case; a trial passes at a score ≥ `passAt`. */
export function trialStats(scores: readonly number[], passAt: number): TrialStats {
  const n = scores.length
  const passes = scores.filter((score) => score >= passAt).length
  return {
    n,
    passes,
    mean: n === 0 ? null : mean(scores),
    variance: variance(scores),
    flaky: passes > 0 && passes < n,
  }
}

/** pass@k of one case: 1 − Π_{i=n−c+1..n} (1 − k/i) (Chen et al., 2021). */
function passAt(n: number, c: number, k: number): number {
  let missAll = 1
  for (let i = n - c + 1; i <= n; i += 1) missAll *= 1 - k / i
  return 1 - missAll
}

/** pass^k of one case: C(c, k) / C(n, k), the chance that k trials drawn all pass (Yao, 2024). */
function passHat(n: number, c: number, k: number): number {
  let ratio = 1
  for (let i = 0; i < k; i += 1) ratio *= Math.max(c - i, 0) / (n - i)
  return ratio
}

/** The Wilson score interval at 95 % of `passes` out of `n`. */
function wilson(passes: number, n: number): readonly [number, number] {
  const share = passes / n
  const z2 = Z * Z
  const centre = (share + z2 / (2 * n)) / (1 + z2 / n)
  const half = (Z / (1 + z2 / n)) * Math.sqrt((share * (1 - share)) / n + z2 / (4 * n * n))
  return [centre - half, centre + half]
}

/**
 * One scorer over the suite, from each case's trial statistics. The mean and standard error are
 * over case means (trials averaged first); the Wilson interval only with one trial per case.
 */
export function suiteStats(cases: readonly TrialStats[], trials: number): SuiteStats {
  const scored = cases.filter((stats) => stats.n > 0)
  const means = scored.flatMap((stats) => (stats.mean === null ? [] : [stats.mean]))
  const spread = variance(means)
  const byK = (formula: (n: number, c: number, k: number) => number) =>
    Array.from({ length: trials }, (_, index) => {
      const k = index + 1
      const eligible = cases.filter((stats) => stats.n >= k)
      return eligible.length === 0 ? null : mean(eligible.map((s) => formula(s.n, s.passes, k)))
    })
  const passing = scored.filter((stats) => stats.passes > 0).length
  return {
    mean: means.length === 0 ? null : mean(means),
    standardError: spread === null ? null : Math.sqrt(spread / means.length),
    ...(trials === 1 && scored.length > 0 && { wilson: wilson(passing, scored.length) }),
    passAtK: byK(passAt),
    passHatK: byK(passHat),
  }
}
