// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: run each case several times, because a model's answers vary, and read how often each
// case passes, which cases are flaky, and the suite's pass@k and pass^k.
import { defineAgent } from '@lugos/core'
import {
  type EvalCase,
  exactMatch,
  runGoldenSet,
  type SuiteStats,
  type TrialScores,
  type TrialStats,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

type Question = EvalCase & { readonly input: string }

const cases: readonly Question[] = [
  { id: 'refunds', input: 'When are refunds paid?', expected: { output: 'Within 14 days.' } },
  { id: 'hours', input: 'When do you open?', expected: { output: 'At 9.' } },
]

// The scripted model answers right on some trials only: the variation a real model shows.
const answers: Record<string, readonly string[]> = {
  refunds: ['Within 14 days.', 'Within 14 days.', 'Within 14 days.', 'Within 14 days.'],
  hours: ['At 9.', 'At 10.', 'At 9.', 'At 10.'],
}

// Each run gets a fresh agent: concurrent runs must not share one scripted model.
const runCase = (testCase: Question, trial: number) =>
  defineAgent({
    name: 'help-desk',
    model: fakeModel([
      [
        { type: 'text-delta', delta: answers[testCase.id]?.[trial] ?? '' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    budget: { maxSteps: 1 },
    clock: fixedClock(0),
    ids: sequentialIds(`${testCase.id}-${trial}-`),
  }).run(testCase.input)

describe('measure a flaky agent over several trials', () => {
  it('given 4 trials per case run 4 at a time, when runGoldenSet runs, then each case gets its trials and statistics, a flaky case is flagged, and the suite gives pass@k and pass^k', async () => {
    const report = await runGoldenSet({
      cases,
      run: runCase,
      scorers: [exactMatch()],
      trials: 4,
      concurrency: 4,
    })

    const [refunds, hours] = report.results
    const trials: readonly TrialScores[] | undefined = hours?.trials
    expect(trials?.map((trial) => trial.scores.exactMatch)).toEqual([
      { score: 1 },
      { score: 0 },
      { score: 1 },
      { score: 0 },
    ])
    const stable: TrialStats | undefined = refunds?.stats?.exactMatch
    expect(stable).toEqual({ n: 4, passes: 4, mean: 1, variance: 0, flaky: false })
    expect(hours?.stats?.exactMatch).toMatchObject({ passes: 2, mean: 0.5, flaky: true })
    // The case score is the mean of its trials.
    expect(hours?.scores.exactMatch).toEqual({ score: 0.5 })

    const suite: SuiteStats | undefined = report.suite?.exactMatch
    expect(suite?.mean).toBe(0.75)
    // pass@k: at least one of k trials passes; pass^k: all k trials pass. Index k − 1.
    expect(suite?.passAtK[0]).toBe(0.75)
    expect(suite?.passAtK[1]).toBeCloseTo((1 + 5 / 6) / 2, 12)
    expect(suite?.passHatK[1]).toBeCloseTo((1 + 1 / 6) / 2, 12)
    // With several trials per case, outcomes are correlated: no Wilson interval.
    expect(suite).not.toHaveProperty('wilson')
  })
})
