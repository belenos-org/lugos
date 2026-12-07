// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: score a sample of production runs as they end, without slowing the answers down, and
// send the results to the application's own store.
import { defineAgent } from '@lugos/core'
import {
  defineScorer,
  type Feedback,
  type OnlineOptions,
  type ScoredAgent,
  scoredAgent,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const helpDesk = defineAgent({
  name: 'help-desk',
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'Refunds are paid within 14 days.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
    [
      { type: 'text-delta', delta: 'We open at 9.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  budget: { maxSteps: 1 },
  clock: fixedClock(0),
  ids: sequentialIds('run-'),
})

// A cheap check a production run can pass without an expected answer.
const concise = defineScorer({
  name: 'concise',
  score: ({ result }) => ({ score: String(result.output).length <= 80 ? 1 : 0 }),
})

describe('score production runs in the background', () => {
  it('given a scored agent sampling every other run, when the application serves two questions, then the answers are unchanged and the sampled run reaches the sink as feedback', async () => {
    const stored: Feedback[] = []
    const errors: unknown[] = []
    let seen = 0
    const options: OnlineOptions = {
      scorers: [concise],
      // The sampling rate is the application's: here, every other run.
      sample: () => seen++ % 2 === 0,
      // The application's store; a failing store goes to onError, never to the user.
      sink: (records) => {
        stored.push(...records)
      },
      clock: fixedClock(Date.UTC(2026, 11, 3)),
      onError: (error) => errors.push(error),
      onDrop: (runId) => errors.push(`dropped ${runId}`),
    }
    const agent: ScoredAgent<unknown, unknown> = scoredAgent(helpDesk, options)

    const first = await agent.run('When are refunds paid?').result
    const second = await agent.run('When do you open?').result
    // Before shutting down, wait for the scorings still pending.
    await agent.flush()

    expect([first.output, second.output]).toEqual([
      'Refunds are paid within 14 days.',
      'We open at 9.',
    ])
    expect(stored).toEqual([
      { runId: 'run-1', name: 'concise', at: Date.UTC(2026, 11, 3), value: 1 },
    ])
    expect(errors).toEqual([])
  })
})
