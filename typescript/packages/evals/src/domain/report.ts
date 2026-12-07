// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Aggregates the scores of a golden set into a JSON report (ADR 0004, section 5).
import { LugosConfigError } from '@lugos/core'
import type { ScoreResult } from './score.ts'

/** The scores of one case, keyed by scorer name. */
export type CaseScores = {
  readonly caseId: string
  readonly runId?: string
  readonly scores: { readonly [scorer: string]: ScoreResult }
  readonly trials?: readonly TrialScores[]
  readonly stats?: { readonly [scorer: string]: TrialStats }
}

/** The scores of one trial of a case. */
export type TrialScores = {
  readonly runId?: string
  readonly scores: { readonly [scorer: string]: ScoreResult }
}

/** One scorer over the trials of a case (ADR 0014, section 7). */
export type TrialStats = {
  readonly n: number
  readonly passes: number
  readonly mean: number | null
  readonly variance: number | null
  readonly flaky: boolean
}

/** One scorer over the suite: `passAtK[k − 1]` and `passHatK[k − 1]` for k = 1 … trials. */
export type SuiteStats = {
  readonly mean: number | null
  readonly standardError: number | null
  readonly wilson?: readonly [number, number]
  readonly passAtK: readonly (number | null)[]
  readonly passHatK: readonly (number | null)[]
}

/** One scorer over the set: the mean of its scored cases (`null` when none), and the counts. */
export type ScorerSummary = {
  readonly mean: number | null
  readonly scored: number
  readonly notScored: number
}

/** The JSON report of a golden set. Unscored cases are counted apart, never as 0. */
export type GoldenSetReport = {
  readonly cases: number
  readonly scorers: { readonly [scorer: string]: ScorerSummary }
  readonly results: readonly CaseScores[]
  readonly summaries?: { readonly [summary: string]: ScoreResult }
  readonly suite?: { readonly [scorer: string]: SuiteStats }
}

/** Throws on a repeated name, which would merge two columns of the report. */
export function checkUnique(what: string, names: readonly string[]): void {
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) throw new LugosConfigError(`${what} ${repeated} appears twice`)
}

function summarize(results: readonly CaseScores[], scorer: string): ScorerSummary {
  const scores: number[] = []
  for (const { scores: byScorer } of results) {
    const result = byScorer[scorer]
    if (result !== undefined && 'score' in result) scores.push(result.score)
  }
  const total = scores.reduce((sum, score) => sum + score, 0)
  return {
    mean: scores.length === 0 ? null : total / scores.length,
    scored: scores.length,
    notScored: results.length - scores.length,
  }
}

/** Builds the report of `results`, scored by the scorers named `scorers`. */
export function buildReport(
  scorers: readonly string[],
  results: readonly CaseScores[],
): GoldenSetReport {
  return {
    cases: results.length,
    scorers: Object.fromEntries(scorers.map((name) => [name, summarize(results, name)])),
    results,
  }
}

/** The own entries of `record` sorted by key in code-unit order, whatever their insertion order. */
export function byName<T>(record: { readonly [name: string]: T }): readonly [string, T][] {
  return Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1))
}
