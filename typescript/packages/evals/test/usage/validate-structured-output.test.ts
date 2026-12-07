// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check that every answer of a golden set has the structure the application expects.
// No guide runs schemaValid yet; this file is its documentation.
import { type AgentEvent, LugosConfigError } from '@lugos/core'
import { defineScorer, runGoldenSet, schemaValid, type ValidatingSchema } from '@lugos/evals'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'

// Any Standard Schema validates: zod here, or the application's own validator.
const Answer = z.object({ answer: z.string(), sources: z.array(z.string()) })

// The recorded runs of each case: one structured answer, one plain text.
const outputs: Record<string, unknown> = {
  structured: { answer: 'Within 14 days.', sources: ['refunds#0'] },
  'plain-text': 'Within 14 days.',
}
const recorded = (id: string): AgentEvent[] => [
  { type: 'run.started', runId: `run-${id}`, agent: 'help-desk' },
  { type: 'run.finished', stopReason: 'end', output: outputs[id] },
]

describe('validate structured output', () => {
  it('FR-SC4: given outputs valid and invalid against a schema, when schemaValid scores them, then a valid output scores 1 and an invalid one 0', async () => {
    expectTypeOf(Answer).toExtend<ValidatingSchema>()

    const report = await runGoldenSet({
      cases: [{ id: 'structured' }, { id: 'plain-text' }],
      run: (testCase) => recorded(testCase.id),
      scorers: [schemaValid(Answer)],
    })

    expect(report.results).toEqual([
      { caseId: 'structured', scores: { schemaValid: { score: 1 } } },
      { caseId: 'plain-text', scores: { schemaValid: { score: 0 } } },
    ])
  })

  it('given a hand-written asynchronous validator with the Standard Schema shape, when schemaValid scores runs with it, then it is used as is; a second schemaValid in the same set is refused unless renamed', async () => {
    // `validate` may return a promise, as the Standard Schema allows: the scorer awaits it.
    const nonEmptyText: ValidatingSchema = {
      '~standard': {
        validate: async (value) =>
          typeof value === 'string' && value !== ''
            ? {}
            : { issues: [{ message: 'a non-empty text' }] },
      },
    }

    const report = await runGoldenSet({
      cases: [{ id: 'structured' }, { id: 'plain-text' }],
      run: (testCase) => recorded(testCase.id),
      scorers: [schemaValid(nonEmptyText)],
    })
    expect(report.scorers.schemaValid).toEqual({ mean: 0.5, scored: 2, notScored: 0 })

    // Each scorer is a column named after it: two schemaValid scorers in one set would merge.
    await expect(
      runGoldenSet({
        cases: [{ id: 'structured' }],
        run: (testCase) => recorded(testCase.id),
        scorers: [schemaValid(Answer), schemaValid(nonEmptyText)],
      }),
    ).rejects.toThrow(LugosConfigError)
    // To check two schemas, give the second its own name with defineScorer.
    const textValid = defineScorer({
      name: 'textValid',
      score: (input) => schemaValid(nonEmptyText).score(input),
    })
    const both = await runGoldenSet({
      cases: [{ id: 'structured' }],
      run: (testCase) => recorded(testCase.id),
      scorers: [schemaValid(Answer), textValid],
    })
    expect(both.results[0]?.scores).toEqual({ schemaValid: { score: 1 }, textValid: { score: 0 } })
  })
})
