// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: answer a repeated question from your own cache instead of paying for another model call.
// Reference: the @lugos/models README, "cachedModel" and "What to know before using it".
import { defineAgent, type ModelPort, type ModelStreamPart } from '@lugos/core'
import { type CachedModelOptions, cachedModel, type ModelCache } from '@lugos/models'
import { fakeModel } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const answer: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'We open at 9.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 40, outputTokens: 5 },
  },
]

describe('replay a cached reply', () => {
  it('given cachedModel over a model and a store of your own, when the same question is asked twice, then the model is called once and the second run replays the reply at zero usage', async () => {
    // The store is yours: a Map here, a key-value service in production, with your own lifetime.
    const entries = new Map<string, readonly ModelStreamPart[]>()
    const cache: ModelCache = {
      get: async (key) => entries.get(key),
      set: async (key, parts) => {
        entries.set(key, parts)
      },
    }
    const provider = fakeModel([answer], { id: 'host:large' })
    const model = cachedModel(provider, cache)
    const agent = defineAgent({ name: 'faq', model, budget: { maxSteps: 1 } })

    const first = await agent.run('When do you open?').result
    const second = await agent.run('When do you open?').result

    expect(first.output).toBe('We open at 9.')
    expect(second.output).toBe('We open at 9.')
    expect(provider.requests).toHaveLength(1)
    expect(first.usage).toEqual({ inputTokens: 40, outputTokens: 5 })
    expect(second.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    expect(model.id).toBe('host:large')
  })

  it('given a store that is down and a key scoped by tenant, when a question is asked, then the model still answers and onError receives the store failure', async () => {
    const cache: ModelCache = {
      get: () => Promise.reject(new Error('store unreachable')),
      set: () => Promise.reject(new Error('store unreachable')),
    }
    const failures: string[] = []
    const options: CachedModelOptions = {
      // Put in the key whatever changes the answer and is not in the request: here, the tenant.
      key: (request) => `tenant-a:${JSON.stringify(request.messages)}`,
      onError: (error) => failures.push(String(error)),
    }
    const model = cachedModel(fakeModel([answer], { id: 'host:large' }), cache, options)
    const agent = defineAgent({ name: 'faq', model, budget: { maxSteps: 1 } })

    const result = await agent.run('When do you open?').result
    await new Promise((resolve) => setTimeout(resolve, 0)) // the write is not awaited

    expect(result.output).toBe('We open at 9.')
    expect(failures).toEqual(['Error: store unreachable', 'Error: store unreachable'])
    expectTypeOf(cachedModel).returns.toEqualTypeOf<ModelPort>()
    expectTypeOf<ModelCache['get']>().returns.toEqualTypeOf<
      Promise<readonly ModelStreamPart[] | undefined>
    >()
  })
})
