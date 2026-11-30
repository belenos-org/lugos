// SPDX-License-Identifier: CECILL-C
// The deterministic score functions of the built-in scorers (ADR 0004, section 5).
import type { Money, RunResult } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { type Passage, retrievedPassages } from './passages.ts'
import type { ScoredRun, ScoreResult, ScorerInput } from './score.ts'

/** Reads the passage ids an answer cites; the answer's format is the application's. */
export type CitedAccessor = (result: RunResult) => readonly string[]

const binary = (passed: boolean): ScoreResult => ({ score: passed ? 1 : 0 })

/** 1 when the observed abstention matches the case's `shouldAbstain`; unlabelled cases are not scored. */
export function scoreAbstention(
  input: ScorerInput,
  abstained: (run: ScoredRun) => boolean,
): ScoreResult {
  const expected = input.case.shouldAbstain
  if (expected === undefined)
    return { notScored: `case ${input.case.id} has no shouldAbstain label` }
  return binary(abstained({ events: input.events, result: input.result }) === expected)
}

/** The share of distinct cited ids that were retrieved in the run. */
export function scoreCitations(
  input: ScorerInput,
  cited: CitedAccessor,
  tool?: string,
): ScoreResult {
  const ids = new Set(cited(input.result))
  if (ids.size === 0) return { notScored: 'the answer cites no passage' }
  const retrieved = retrievedPassages(input.events, tool)
  if ('notScored' in retrieved) return retrieved
  const known = new Set(retrieved.passages.map((passage) => passage.id))
  return { score: [...ids].filter((id) => known.has(id)).length / ids.size }
}

/** Forbidden passage ids, or a predicate on a retrieved passage. */
export type Forbidden = readonly string[] | ((passage: Passage) => boolean)

/** 1 when no retrieved passage, and no cited id, is forbidden. */
export function scoreForbidden(
  input: ScorerInput,
  forbidden: Forbidden,
  cited?: CitedAccessor,
  tool?: string,
): ScoreResult {
  const retrieved = retrievedPassages(input.events, tool)
  if ('notScored' in retrieved) return retrieved
  const isForbidden =
    typeof forbidden === 'function'
      ? forbidden
      : (passage: Passage) => forbidden.includes(passage.id)
  const citedIds = cited === undefined ? [] : cited(input.result)
  const forbiddenIds = typeof forbidden === 'function' ? [] : forbidden
  return binary(
    !retrieved.passages.some(isForbidden) && !citedIds.some((id) => forbiddenIds.includes(id)),
  )
}

/** Throws unless `limit` is a finite, non-negative amount. */
export function checkLimit(limit: Money): Money {
  if (!(Number.isFinite(limit.amount) && limit.amount >= 0)) {
    throw new LugosConfigError(
      `a cost limit must be a finite, non-negative amount, not ${limit.amount}`,
    )
  }
  return limit
}

/** 1 when the run's cost is within `limit`; a run without cost is not scored. */
export function scoreCost(input: ScorerInput, limit: Money): ScoreResult {
  const cost = input.result.cost
  if (cost === undefined) return { notScored: 'the run has no cost' }
  if (cost.currency !== limit.currency) {
    throw new LugosConfigError(
      `cannot compare a cost in ${cost.currency} with a limit in ${limit.currency}`,
    )
  }
  return binary(cost.amount <= limit.amount)
}
