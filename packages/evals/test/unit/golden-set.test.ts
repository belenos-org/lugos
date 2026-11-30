// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { AgentEvent } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { defineScorer, type EvalCase, runGoldenSet } from '../../src/index.ts'
import { runOf } from '../support/runs.ts'

type Question = EvalCase & { readonly question: string }

const cases: readonly Question[] = [
  { id: 'q1', question: 'one', shouldAbstain: false },
  { id: 'q2', question: 'two', shouldAbstain: true },
  { id: 'q3', question: 'three' },
]

/** Scores 1 for `one`, 0.5 for `two`, and does not score `three`. */
const byQuestion = defineScorer<Question>({
  name: 'byQuestion',
  score: ({ case: testCase }) =>
    testCase.question === 'three'
      ? { notScored: 'no expectation' }
      : { score: testCase.question === 'one' ? 1 : 0.5 },
})
const neverScored = defineScorer({ name: 'neverScored', score: () => ({ notScored: 'n/a' }) })
const asyncOne = defineScorer({ name: 'asyncOne', score: async () => ({ score: 1 }) })

async function* streamed(events: readonly AgentEvent[]): AsyncIterable<AgentEvent> {
  yield* events
}

describe('runGoldenSet', () => {
  it('runs every case in order and reports totals, means over scored cases and unscored counts', async () => {
    const asked: string[] = []
    const report = await runGoldenSet({
      cases,
      run: (testCase) => {
        asked.push(testCase.question)
        return testCase.id === 'q2' ? streamed(runOf([]).events) : runOf([]).events
      },
      scorers: [byQuestion, neverScored, asyncOne],
    })

    expect(asked).toEqual(['one', 'two', 'three'])
    expect(report.cases).toBe(3)
    expect(report.scorers).toEqual({
      byQuestion: { mean: 0.75, scored: 2, notScored: 1 },
      neverScored: { mean: null, scored: 0, notScored: 3 },
      asyncOne: { mean: 1, scored: 3, notScored: 0 },
    })
    expect(report.results[2]).toEqual({
      caseId: 'q3',
      scores: {
        byQuestion: { notScored: 'no expectation' },
        neverScored: { notScored: 'n/a' },
        asyncOne: { score: 1 },
      },
    })
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)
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

  it('reports an empty golden set with no mean', async () => {
    const report = await runGoldenSet({ cases: [], run: () => [], scorers: [asyncOne] })
    expect(report).toEqual({
      cases: 0,
      scorers: { asyncOne: { mean: null, scored: 0, notScored: 0 } },
      results: [],
    })
  })

  it('rejects duplicate scorer names and duplicate case ids', async () => {
    await expect(
      runGoldenSet({ cases, run: () => [], scorers: [asyncOne, asyncOne] }),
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
