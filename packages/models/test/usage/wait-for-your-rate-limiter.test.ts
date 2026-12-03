// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep your model calls under a provider's limits, with a limiter of your own.
// Reference: the @lugos/models README, "rateLimited" and "What to know before using it".
import { defineAgent, type ModelStreamPart, type ReportedUsage } from '@lugos/core'
import { type RateLimiter, rateLimited } from '@lugos/models'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const answer = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 30, outputTokens: 4 },
  },
]

/** A limiter of one model call at a time, that also counts the tokens reported. */
function oneAtATime() {
  let busy = false
  const waiting: (() => void)[] = []
  const used: ReportedUsage[] = []
  const limiter: RateLimiter = {
    async acquire(_request, signal) {
      while (busy) {
        signal.throwIfAborted()
        await new Promise<void>((resolve) => waiting.push(resolve))
      }
      signal.throwIfAborted()
      busy = true
      return () => {
        busy = false
        waiting.shift()?.()
      }
    },
    record: (usage) => used.push(usage),
  }
  return { limiter, used }
}

describe('wait for your rate limiter', () => {
  it('given rateLimited over a model and a limiter of one model call at a time, when two runs start together, then both answer, one after the other, and the limiter sees each usage', async () => {
    const { limiter, used } = oneAtATime()
    const model = rateLimited(fakeModel([answer('First.'), answer('Second.')]), limiter)
    const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })

    const results = await Promise.all([agent.run('One').result, agent.run('Two').result])

    expect(results.map((result) => result.output)).toEqual(['First.', 'Second.'])
    expect(used).toEqual([
      { inputTokens: 30, outputTokens: 4 },
      { inputTokens: 30, outputTokens: 4 },
    ])
  })

  it('given a limiter with no free slot, when the run is stopped while it waits, then the limiter rejects with the signal reason, the model is never called and the run ends aborted', async () => {
    const provider = fakeModel([answer('Never.')])
    let queue = () => {}
    const queued = new Promise<void>((resolve) => {
      queue = resolve
    })
    const model = rateLimited(provider, {
      // No slot ever comes free here; on abort, a limiter must reject with signal.reason.
      acquire: (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          queue()
        }),
    })
    const controller = new AbortController()
    const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })

    const outcome = agent.run('Hi', { signal: controller.signal }).result
    await queued
    controller.abort()
    const result = await outcome

    expect(result.stopReason).toBe('aborted')
    expect(provider.requests).toEqual([])
  })
})
