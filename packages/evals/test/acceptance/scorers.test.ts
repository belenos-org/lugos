// SPDX-License-Identifier: CECILL-C
import type { RunResult } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  abstainedCorrectly,
  citationsInContext,
  costUnder,
  noForbiddenSource,
  type ScoredRun,
  schemaValid,
} from '../../src/index.ts'
import { found, passage, retrieval, runOf } from '../support/runs.ts'

/** The answer cites passage ids written as `[id]` in its text. */
const citedInText = (result: RunResult): readonly string[] =>
  typeof result.output === 'string'
    ? [...result.output.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '')
    : []

/** The application's definition: a run abstains when its answer says so. */
const saysUnknown = (run: ScoredRun): boolean => run.result.output === 'I do not know.'

describe('scorers', () => {
  it('FR-SC1: given cases labelled to abstain or answer, observed runs and a caller abstained accessor, when abstainedCorrectly scores them, then matching cases score 1, others 0 and an unlabelled case is not scored', async () => {
    const scorer = abstainedCorrectly({ abstained: saysUnknown })
    const abstaining = runOf([found()], { output: 'I do not know.' })
    const answering = runOf([found(passage('a#0'))], { output: 'It is 42 [a#0].' })

    const scores = await Promise.all([
      scorer.score({ case: { id: 'q1', shouldAbstain: true }, ...abstaining }),
      scorer.score({ case: { id: 'q2', shouldAbstain: false }, ...answering }),
      scorer.score({ case: { id: 'q3', shouldAbstain: true }, ...answering }),
      scorer.score({ case: { id: 'q4', shouldAbstain: false }, ...abstaining }),
      scorer.score({ case: { id: 'q5' }, ...answering }),
    ])

    expect(scorer.name).toBe('abstainedCorrectly')
    expect(scores.slice(0, 4)).toEqual([{ score: 1 }, { score: 1 }, { score: 0 }, { score: 0 }])
    expect(scores[4]).toEqual({ notScored: expect.any(String) })
  })

  it('FR-SC2: given a run that cites retrieved and unretrieved passage ids read by a caller cited accessor, when citationsInContext scores it, then the score is the share of cited ids retrieved in that run and an answer without citations is not scored', async () => {
    const scorer = citationsInContext({ cited: citedInText })
    const testCase = { id: 'q1' }
    const citing = runOf([found(passage('a#0'), passage('a#1'), passage('b#0'))], {
      output: 'Yes [a#0], since [b#0], see [c#4] and [d#1].',
    })
    const silent = runOf([found(passage('a#0'))], { output: 'Yes.' })

    expect(await scorer.score({ case: testCase, ...citing })).toEqual({ score: 0.5 })
    expect(await scorer.score({ case: testCase, ...silent })).toEqual({
      notScored: expect.any(String),
    })
  })

  it('FR-SC3: given a run that retrieved a forbidden passage, one with an edited retrieval result and one with a truncated retrieval result, when noForbiddenSource scores them, then the first scores 0, the edited one is unwrapped and scored, the truncated one is not scored and a run without forbidden passages scores 1', async () => {
    const scorer = noForbiddenSource({
      forbidden: (retrieved) => retrieved.source.status === 'draft',
    })
    const testCase = { id: 'q1' }
    const forbidden = runOf([found(passage('a#0'), passage('draft#0', 'draft'))])
    const edited = runOf([
      retrieval({
        editedInput: { query: 'drafts too' },
        output: { abstain: false, passages: [passage('draft#1', 'draft')] },
      }),
    ])
    const truncated = runOf([
      retrieval({ truncated: true, originalBytes: 90_000, preview: '{"abstain":false' }),
    ])
    const clean = runOf([found(passage('a#0'), passage('b#2'))])

    expect(await scorer.score({ case: testCase, ...forbidden })).toEqual({ score: 0 })
    expect(await scorer.score({ case: testCase, ...edited })).toEqual({ score: 0 })
    expect(await scorer.score({ case: testCase, ...truncated })).toEqual({
      notScored: expect.any(String),
    })
    expect(await scorer.score({ case: testCase, ...clean })).toEqual({ score: 1 })
  })

  it('FR-SC4: given outputs valid and invalid against a schema and runs under and over a cost limit, when schemaValid and costUnder score them, then valid or under score 1, others 0 and a run without cost is not scored by costUnder', async () => {
    const answerSchema = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value: unknown) =>
          typeof value === 'object' && value !== null && 'answer' in value
            ? { value }
            : { issues: [{ message: 'answer is required' }] },
      },
    } as const
    const valid = schemaValid(answerSchema)
    const cheap = costUnder({ amount: 0.01, currency: 'EUR' })
    const testCase = { id: 'q1' }

    expect(await valid.score({ case: testCase, ...runOf([], { output: { answer: 42 } }) })).toEqual(
      { score: 1 },
    )
    expect(await valid.score({ case: testCase, ...runOf([], { output: 'forty-two' }) })).toEqual({
      score: 0,
    })
    const under = runOf([], { cost: { amount: 0.01, currency: 'EUR' } })
    const over = runOf([], { cost: { amount: 0.011, currency: 'EUR' } })
    expect(await cheap.score({ case: testCase, ...under })).toEqual({ score: 1 })
    expect(await cheap.score({ case: testCase, ...over })).toEqual({ score: 0 })
    expect(await cheap.score({ case: testCase, ...runOf([]) })).toEqual({
      notScored: expect.any(String),
    })
  })
})
