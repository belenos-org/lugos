// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-SC5: the synthetic golden set runs offline, twice, into identical reports in which unscored
// cases are counted apart, never as 0.
import type { GoldenSetReport } from '@lugos/evals'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { articles } from './corpus.ts'
import { questions } from './questions.ts'
import { runLibraryGoldenSet } from './run.ts'

/** The mean of the cases that `scorer` scored, recomputed from the per-case results. */
function meanOfScored(report: GoldenSetReport, scorer: string): number | null {
  const scores = report.results.flatMap(({ scores: byScorer }) => {
    const result = byScorer[scorer]
    return result !== undefined && 'score' in result ? [result.score] : []
  })
  return scores.length === 0 ? null : scores.reduce((sum, score) => sum + score, 0) / scores.length
}

describe('golden-set example', () => {
  it('FR-SC5: given the synthetic golden set (30 questions, 10 out of corpus) with scripted models and the deterministic embedder, when runGoldenSet runs twice, then there are 0 network attempts, both reports are identical, and unscored cases are counted apart, never as 0', async () => {
    const denial = denyNetwork()
    const reports: GoldenSetReport[] = []
    try {
      reports.push(await runLibraryGoldenSet())
      reports.push(await runLibraryGoldenSet())
      expect(denial.attempts).toEqual([])
    } finally {
      denial.restore()
    }
    const [first, second] = reports

    // The set as specified: 30 questions, 10 out of corpus, over published and draft articles.
    expect(questions).toHaveLength(30)
    expect(questions.filter((question) => question.shouldAbstain)).toHaveLength(10)
    expect(
      articles.filter((article) => article.metadata.status === 'draft').length,
    ).toBeGreaterThan(0)

    // Both runs give the same report.
    expect(second).toEqual(first)
    expect(first?.cases).toBe(30)

    // Unscored cases are counted apart: the 10 abstaining answers cite nothing, so
    // citationsInContext does not score them, and its mean covers the 20 scored cases only.
    expect(first?.scorers).toEqual({
      abstainedCorrectly: { mean: 1, scored: 30, notScored: 0 },
      citationsInContext: { mean: 1, scored: 20, notScored: 10 },
      noForbiddenSource: { mean: 1, scored: 30, notScored: 0 },
      // Retrieval abstained on 8 of the 10 out-of-corpus questions; the 20 answerable ones are
      // not scored by this scorer, so its mean is over 10 cases, not 30.
      retrievalAbstained: { mean: 0.8, scored: 10, notScored: 20 },
    })
    for (const name of Object.keys(first?.scorers ?? {})) {
      expect(first?.scorers[name]?.mean).toBe(
        first === undefined ? null : meanOfScored(first, name),
      )
    }
    for (const question of questions) {
      const citations = first?.results.find((result) => result.caseId === question.id)?.scores
        .citationsInContext
      if (question.shouldAbstain) {
        expect(citations).toEqual({ notScored: 'the answer cites no passage' })
      } else {
        expect(citations).toEqual({ score: 1 })
      }
    }
    // The model's { status: 'draft' } filter cannot reach the draft: that search abstained.
    const probe = questions.find((question) => question.filter !== undefined)
    expect(probe?.filter).toEqual({ status: 'draft' })
    expect(
      first?.results.find((result) => result.caseId === probe?.id)?.scores.retrievalAbstained,
    ).toEqual({ score: 1 })
  })
})
