// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Checks a golden-set report against minimum means (ADR 0007, section 5). It returns values:
// failing a CI job on them is the caller's script.
import { LugosConfigError } from '@lugos/core'
import { byName, type GoldenSetReport } from './report.ts'

/**
 * One scorer's threshold: its mean over scored cases, the minimum, and whether the mean reaches
 * it. A scorer with no scored case has `mean: null` and fails with `reason`.
 */
export type ThresholdCheck = { readonly scorer: string; readonly minimum: number } & (
  | { readonly mean: number; readonly passed: boolean }
  | { readonly mean: null; readonly passed: false; readonly reason: 'no scored case' }
)

/**
 * Checks each `{ [scorer]: minimum }` against the report's means, sorted by scorer name.
 * Not-scored cases never count as 0. A threshold naming a scorer the report lacks throws
 * `LugosConfigError`.
 */
export function checkThresholds(
  report: GoldenSetReport,
  thresholds: { readonly [scorer: string]: number },
): readonly ThresholdCheck[] {
  // Summary scorers share the scorers' key space: their score is their mean.
  const summaries = new Map<string, { readonly mean: number | null }>(
    Object.entries(report.scorers),
  )
  for (const [name, result] of Object.entries(report.summaries ?? {})) {
    summaries.set(name, { mean: 'score' in result ? result.score : null })
  }
  return byName(thresholds).map(([scorer, minimum]): ThresholdCheck => {
    const mean = summaries.get(scorer)?.mean
    if (mean === undefined) throw new LugosConfigError(`threshold for unknown scorer ${scorer}`)
    return mean === null
      ? { scorer, minimum, mean, passed: false, reason: 'no scored case' }
      : { scorer, minimum, mean, passed: mean >= minimum }
  })
}
