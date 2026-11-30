// SPDX-License-Identifier: CECILL-C
import type { AgentEvent } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { citationsInContext, costUnder, noForbiddenSource, schemaValid } from '../../src/index.ts'
import { found, passage, retrieval, runOf } from '../support/runs.ts'

const testCase = { id: 'q1' }
const notScored = { notScored: expect.any(String) }
const citing =
  (...ids: string[]) =>
  (): readonly string[] =>
    ids

describe('reading passages', () => {
  it('counts a cited id once and ignores error results and other tools', async () => {
    const scorer = citationsInContext({ cited: citing('a#0', 'a#0', 'b#0'), tool: 'search' })
    const events: AgentEvent[] = [
      found(passage('a#0')),
      retrieval({ abstain: false, passages: [passage('b#0')] }, 'other'),
      {
        type: 'tool.result',
        result: {
          callId: 'x',
          name: 'search',
          kind: 'error',
          output: { code: 'tool_failed', message: 'down' },
        },
      },
      retrieval('plain text'),
    ]
    expect(await scorer.score({ case: testCase, ...runOf(events) })).toEqual({ score: 0.5 })
  })

  it('reads every tool whose result has the citation shape when no tool is named', async () => {
    const scorer = citationsInContext({ cited: citing('a#0', 'b#0') })
    const events = [
      found(passage('a#0')),
      retrieval({ abstain: false, passages: [passage('b#0')] }, 'other'),
    ]
    expect(await scorer.score({ case: testCase, ...runOf(events) })).toEqual({ score: 1 })
  })

  it('does not score a truncated retrieval result, edited or not, nor a malformed one', async () => {
    const scorer = citationsInContext({ cited: citing('a#0') })
    const truncatedEdit = retrieval({
      editedInput: {},
      output: { truncated: true, originalBytes: 9, preview: '' },
    })
    const malformed = retrieval({ abstain: false, passages: [{ id: 'a#0' }] })
    for (const event of [truncatedEdit, malformed]) {
      expect(
        await scorer.score({ case: testCase, ...runOf([found(passage('a#0')), event]) }),
      ).toEqual(notScored)
    }
  })

  it('ignores a truncated result of another tool when the retrieval tool is named', async () => {
    const scorer = citationsInContext({ cited: citing('a#0'), tool: 'search' })
    const events = [
      found(passage('a#0')),
      retrieval({ truncated: true, originalBytes: 9, preview: '' }, 'other'),
    ]
    expect(await scorer.score({ case: testCase, ...runOf(events) })).toEqual({ score: 1 })
  })
})

describe('noForbiddenSource', () => {
  it('matches forbidden passage ids among retrieved and cited passages', async () => {
    const byId = noForbiddenSource({ forbidden: ['draft#0'] })
    const citingDraft = noForbiddenSource({ forbidden: ['draft#0'], cited: citing('draft#0') })
    const run = runOf([found(passage('a#0'))])
    expect(await byId.score({ case: testCase, ...run })).toEqual({ score: 1 })
    expect(await citingDraft.score({ case: testCase, ...run })).toEqual({ score: 0 })
    expect(await byId.score({ case: testCase, ...runOf([found(passage('draft#0'))]) })).toEqual({
      score: 0,
    })
  })

  it('scores 1 for a run that retrieved nothing', async () => {
    const scorer = noForbiddenSource({ forbidden: () => true })
    expect(await scorer.score({ case: testCase, ...runOf([]) })).toEqual({ score: 1 })
  })
})

describe('schemaValid', () => {
  it('accepts a synchronous Standard Schema', async () => {
    const strings = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) =>
          typeof value === 'string' ? { value } : { issues: [{ message: 'a string' }] },
      },
    } as const
    expect(await schemaValid(strings).score({ case: testCase, ...runOf([]) })).toEqual({ score: 1 })
  })
})

describe('costUnder', () => {
  it('rejects an invalid limit and a cost in another currency', async () => {
    expect(() => costUnder({ amount: -1, currency: 'EUR' })).toThrow(LugosConfigError)
    expect(() => costUnder({ amount: Number.NaN, currency: 'EUR' })).toThrow(LugosConfigError)
    const run = runOf([], { cost: { amount: 0.001, currency: 'USD' } })
    await expect(
      costUnder({ amount: 1, currency: 'EUR' }).score({ case: testCase, ...run }),
    ).rejects.toBeInstanceOf(LugosConfigError)
  })
})
