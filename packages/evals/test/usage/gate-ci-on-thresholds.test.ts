// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: fail a CI job when a scorer's mean falls below the minimum the team agreed on.
// The guide gates a passing report and one with a regression (docs/guides/evals.md, "A complete
// program" and "Failure cases"); this file shows every field of a check and the threshold mistakes.
import { type AgentEvent, LugosConfigError } from '@lugos/core'
import {
  checkThresholds,
  defineScorer,
  runGoldenSet,
  type ScoreResult,
  type ThresholdCheck,
} from '@lugos/evals'
import { describe, expect, expectTypeOf, it } from 'vitest'

// Stands in for judges of the application's own: a fixed score, or no score, per case.
const verdicts: Record<string, Record<string, ScoreResult>> = {
  q1: { relevance: { score: 1 }, faithfulness: { score: 0.5 } },
  q2: { relevance: { score: 0.5 }, faithfulness: { score: 0.5 } },
  q3: { relevance: { notScored: 'no label' }, faithfulness: { notScored: 'no label' } },
}
const judge = (name: string) =>
  defineScorer({
    name,
    score: ({ case: testCase }) => verdicts[testCase.id]?.[name] ?? { notScored: 'no judge' },
  })
const finished: AgentEvent[] = [{ type: 'run.finished', stopReason: 'end', output: 'An answer.' }]

const report = await runGoldenSet({
  cases: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }],
  run: () => finished,
  scorers: [judge('relevance'), judge('faithfulness'), judge('Judged')],
})

describe('gate CI on thresholds', () => {
  it('FR-EV3: given a report and thresholds: one met, one missed, one for a scorer whose cases are all not scored; a threshold naming an unknown scorer, when checkThresholds checks them, then the first passes; the second fails with its mean and minimum; the third fails with "no scored case"; not-scored cases never count as 0; the unknown scorer throws LugosConfigError', () => {
    const checks = checkThresholds(report, { relevance: 0.75, faithfulness: 0.7, Judged: 0.5 })

    // Sorted by scorer name in code-unit order, not by locale: capitals first, so Judged comes
    // before faithfulness. relevance's mean is 0.75 over its two scored cases (q3 is not
    // counted as 0, which would give 0.5), and a mean equal to the minimum passes.
    expect(checks).toEqual<ThresholdCheck[]>([
      { scorer: 'Judged', mean: null, minimum: 0.5, passed: false, reason: 'no scored case' },
      { scorer: 'faithfulness', mean: 0.5, minimum: 0.7, passed: false },
      { scorer: 'relevance', mean: 0.75, minimum: 0.75, passed: true },
    ])

    // A CI script fails the job itself: checkThresholds returns values and never throws on a low score.
    const failed = checks.filter((check) => !check.passed)
    const message = failed
      .map((check) =>
        check.mean === null
          ? `${check.scorer}: ${check.reason}`
          : `${check.scorer}: ${check.mean} < ${check.minimum}`,
      )
      .join('; ')
    expect(message).toBe('Judged: no scored case; faithfulness: 0.5 < 0.7')

    // A check without a mean always carries its reason, and never passes.
    const unscored = checks.find((check) => check.mean === null)
    if (unscored === undefined || unscored.mean !== null)
      throw new Error('expected an unscored check')
    expectTypeOf(unscored.passed).toEqualTypeOf<false>()
    expectTypeOf(unscored.reason).toEqualTypeOf<'no scored case'>()

    expect(() => checkThresholds(report, { relevance: 0.5, relevence: 0.5 })).toThrow(
      LugosConfigError,
    )
    expect(() => checkThresholds(report, { relevance: 0.5, relevence: 0.5 })).toThrow(
      'threshold for unknown scorer relevence',
    )
  })

  it('given a threshold named like an inherited object property, or no threshold at all, when checkThresholds checks them, then the property name is an unknown scorer and no threshold gives no check', () => {
    expect(() => checkThresholds(report, { toString: 0.5 })).toThrow(
      'threshold for unknown scorer toString',
    )
    expect(checkThresholds(report, {})).toEqual([])
  })
})
