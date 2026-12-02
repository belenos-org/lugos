// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal tests. They exist for the coverage thresholds of vitest.config.ts (90 % of lines and
// 85 % of branches of packages/evals/src on Node), which only count code loaded from src/: the
// usage tests load the built entry point and count for nothing there. They keep the coverage of
// the suite before M10 (100 % of lines, 98 % of branches). The documentation is in ../usage/.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkThresholds, defineScorer, runGoldenSet } from '../../src/index.ts'
import { runOf } from '../support/runs.ts'

const asyncOne = defineScorer({ name: 'asyncOne', score: async () => ({ score: 1 }) })

describe('runGoldenSet', () => {
  it('reports means over scored cases only and counts unscored cases apart', async () => {
    const half = defineScorer({
      name: 'half',
      score: ({ case: testCase }) =>
        testCase.id === 'q3' ? { notScored: 'no expectation' } : { score: 0.5 },
    })
    const never = defineScorer({ name: 'never', score: () => ({ notScored: 'n/a' }) })
    const report = await runGoldenSet({
      cases: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }],
      run: () => runOf([]).events,
      scorers: [never, half, asyncOne],
    })
    expect(report.scorers).toEqual({
      never: { mean: null, scored: 0, notScored: 3 },
      half: { mean: 0.5, scored: 2, notScored: 1 },
      asyncOne: { mean: 1, scored: 3, notScored: 0 },
    })
    expect(
      checkThresholds(report, { asyncOne: 1, half: 0.5, never: 0 }).map((c) => c.scorer),
    ).toEqual(['asyncOne', 'half', 'never'])
  })

  it('passes each scorer the run events and the result folded from them', async () => {
    const seen: unknown[] = []
    const run = runOf([], { output: 'folded' })
    await runGoldenSet({
      cases: [{ id: 'q1' }],
      run: () => run.events,
      scorers: [
        defineScorer({
          name: 'spy',
          score: (input) => {
            seen.push(input)
            return { score: 1 }
          },
        }),
      ],
    })
    expect(seen).toEqual([{ case: { id: 'q1' }, events: run.events, result: run.result }])
  })

  it('rejects duplicate scorer names and duplicate case ids', async () => {
    await expect(
      runGoldenSet({ cases: [{ id: 'q1' }], run: () => [], scorers: [asyncOne, asyncOne] }),
    ).rejects.toBeInstanceOf(LugosConfigError)
    await expect(
      runGoldenSet({ cases: [{ id: 'q1' }, { id: 'q1' }], run: () => [], scorers: [asyncOne] }),
    ).rejects.toBeInstanceOf(LugosConfigError)
  })
})

describe('defineScorer', () => {
  it('rejects an empty name', () => {
    expect(() => defineScorer({ name: '', score: () => ({ score: 1 }) })).toThrow(LugosConfigError)
  })

  it('rejects a score outside [0, 1] when scoring', async () => {
    const run = runOf([])
    for (const score of [-0.1, 1.5, Number.NaN]) {
      const scorer = defineScorer({ name: 'broken', score: () => ({ score }) })
      await expect(scorer.score({ case: { id: 'q1' }, ...run })).rejects.toBeInstanceOf(
        LugosConfigError,
      )
    }
  })
})
