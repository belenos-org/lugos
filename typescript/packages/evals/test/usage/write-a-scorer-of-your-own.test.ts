// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: add a rule of the application's own as a scorer, beside the scorers lugos ships.
// The guide lists the idea (docs/guides/evals.md, "The steps", item 4); this file shows a scorer's
// input and result types, scoring one recorded run directly, and the mistakes defineScorer refuses.
import { type AgentEvent, LugosConfigError, resultFromEvents } from '@lugos/core'
import {
  defineScorer,
  type EvalCase,
  runGoldenSet,
  type ScoredRun,
  type ScoreResult,
  type Scorer,
  type ScorerInput,
} from '@lugos/evals'
import { describe, expect, expectTypeOf, it } from 'vitest'

type Ticket = EvalCase & { readonly maxOutputTokens: number }

// A recorded run: the events an agent emitted, as the application logged them.
const recorded: readonly AgentEvent[] = [
  { type: 'run.started', runId: 'run-1', agent: 'help-desk' },
  { type: 'usage', usage: { inputTokens: 120, outputTokens: 40 } },
  { type: 'run.finished', stopReason: 'end', output: 'Refunds are paid within 14 days.' },
]
const run: ScoredRun = { events: recorded, result: resultFromEvents(recorded) }

describe('write a scorer of your own', () => {
  it("given a token limit stored on each case and an asynchronous judge of the caller's own, when they are defined with defineScorer and score a recorded run, then each returns a score in [0, 1] or a reason why the run is not scored", async () => {
    // The case type flows into the scorer: `testCase.maxOutputTokens` is a number here.
    const withinLimit = defineScorer<Ticket>({
      name: 'withinLimit',
      score: ({ case: testCase, result }) => ({
        score: result.usage.outputTokens <= testCase.maxOutputTokens ? 1 : 0,
      }),
    })
    // A judge model, a lookup or any other asynchronous rule: lugos only needs the promise.
    const mentionsDelay = defineScorer({
      name: 'mentionsDelay',
      score: async ({ result }) =>
        typeof result.output === 'string'
          ? { score: /\d+ days/.test(result.output) ? 1 : 0 }
          : { notScored: 'the run gave no text answer' },
    })

    expectTypeOf(withinLimit).toEqualTypeOf<Scorer<Ticket>>()
    expectTypeOf<Parameters<Scorer<Ticket>['score']>[0]>().toEqualTypeOf<ScorerInput<Ticket>>()
    expectTypeOf(mentionsDelay.score).returns.resolves.toEqualTypeOf<ScoreResult>()

    expect(withinLimit.name).toBe('withinLimit')
    expect(await withinLimit.score({ case: { id: 't1', maxOutputTokens: 50 }, ...run })).toEqual({
      score: 1,
    })
    expect(await withinLimit.score({ case: { id: 't2', maxOutputTokens: 10 }, ...run })).toEqual({
      score: 0,
    })
    expect(await mentionsDelay.score({ case: { id: 't1' }, ...run })).toEqual({ score: 1 })
    const stopped = resultFromEvents([{ type: 'run.finished', stopReason: 'max_steps' }])
    expect(await mentionsDelay.score({ case: { id: 't1' }, events: [], result: stopped })).toEqual({
      notScored: 'the run gave no text answer',
    })
    // A failed run (`run.error`) is still scored: its result carries the error and no output.
    const failedEvents: AgentEvent[] = [
      { type: 'run.started', runId: 'run-2', agent: 'help-desk' },
      { type: 'run.error', error: { name: 'Error', message: 'model unreachable' } },
    ]
    const failed = { events: failedEvents, result: resultFromEvents(failedEvents) }
    expect(failed.result.error).toEqual({ name: 'Error', message: 'model unreachable' })
    expect(await mentionsDelay.score({ case: { id: 't1' }, ...failed })).toEqual({
      notScored: 'the run gave no text answer',
    })
  })

  it('given a scorer that returns a score outside [0, 1], when it scores a run, then it rejects with LugosConfigError, and so does the golden set that uses it', async () => {
    for (const score of [-0.1, 1.5, Number.NaN]) {
      const broken = defineScorer({ name: 'broken', score: () => ({ score }) })
      await expect(broken.score({ case: { id: 'q1' }, ...run })).rejects.toThrow(LugosConfigError)
    }
    const percent = defineScorer({ name: 'percent', score: () => ({ score: 80 }) })
    await expect(
      runGoldenSet({ cases: [{ id: 'q1' }], run: () => recorded, scorers: [percent] }),
    ).rejects.toThrow('scorer percent returned 80, outside [0, 1]')
  })

  it('given a scorer without a name, or one that returns a bare number, when it is defined or scores, then the empty name throws LugosConfigError, the bare number does not compile, and compiled anyway it rejects with LugosConfigError (lugos-6v5)', async () => {
    expect(() => defineScorer({ name: '', score: () => ({ score: 1 }) })).toThrow(LugosConfigError)

    // @ts-expect-error: a scorer returns `{ score }` or `{ notScored: reason }`, never a number.
    const bare = defineScorer({ name: 'bare', score: () => 1 })
    // Compiled anyway, it fails when it scores, naming the scorer.
    await expect(bare.score({ case: { id: 'q1' }, ...run })).rejects.toThrow(LugosConfigError)
    await expect(bare.score({ case: { id: 'q1' }, ...run })).rejects.toThrow(
      'scorer bare returned 1, not { score } or { notScored }',
    )
  })
})
