// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal tests. They exist for the coverage thresholds of vitest.config.ts (90 % of lines and
// 85 % of branches of packages/evals/src on Node), which only count code loaded from src/: the
// usage tests load the built entry point and count for nothing there. They keep the coverage of
// the suite before M10 (100 % of lines, 98 % of branches). The documentation is in ../usage/.
import type { AgentEvent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  abstainedCorrectly,
  citationsInContext,
  noForbiddenSource,
  schemaValid,
} from '../../src/index.ts'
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

  it('does not score a truncated retrieval result, edited or not, a malformed one, nor an answer without citations', async () => {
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
      expect(
        await noForbiddenSource({ forbidden: [] }).score({ case: testCase, ...runOf([event]) }),
      ).toEqual(notScored)
    }
    const silent = citationsInContext({ cited: citing() })
    expect(await silent.score({ case: testCase, ...runOf([found(passage('a#0'))]) })).toEqual(
      notScored,
    )
  })
})

describe('abstainedCorrectly', () => {
  it('scores a labelled case and does not score an unlabelled one', async () => {
    const scorer = abstainedCorrectly({ abstained: ({ result }) => result.output === 'No.' })
    const run = runOf([], { output: 'No.' })
    expect(await scorer.score({ case: { id: 'q1', shouldAbstain: true }, ...run })).toEqual({
      score: 1,
    })
    expect(await scorer.score({ case: { id: 'q2' }, ...run })).toEqual(notScored)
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
  it('scores a synchronous and an asynchronous Standard Schema', async () => {
    const strings = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) =>
          typeof value === 'string' ? { value } : { issues: [{ message: 'a string' }] },
      },
    } as const
    const numbers = {
      '~standard': {
        validate: async (value: unknown) =>
          typeof value === 'number' ? {} : { issues: [{ message: 'a number' }] },
      },
    }
    const run = { case: testCase, ...runOf([]) }
    expect(await schemaValid(strings).score(run)).toEqual({ score: 1 })
    expect(await schemaValid(numbers).score(run)).toEqual({ score: 0 })
  })
})
