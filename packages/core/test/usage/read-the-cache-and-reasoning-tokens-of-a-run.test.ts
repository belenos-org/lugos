// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: read how many input tokens a provider served from its prompt cache, wrote to it, and how
// many output tokens the model spent on reasoning, per model call and over a run, and sum usages
// across runs with addUsage. The detail counts are subsets of the totals, absent when the provider
// does not report them; budgets read only the totals.

import {
  addUsage,
  defineAgent,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type Tool,
  type Usage,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:scripted',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

const lookup: Tool = {
  name: 'lookup',
  description: 'Look up an order.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ status: 'shipped' }),
}

describe('read the cache and reasoning tokens of a run', () => {
  it('given a provider that reports cached, cache-write and reasoning tokens on one model call and none on the next, when the run ends, then each usage event carries what its model call reported, the run total sums the details it saw, and addUsage sums two runs', async () => {
    const { model } = scriptedModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: {
            inputTokens: 1200,
            outputTokens: 40,
            cachedInputTokens: 1000,
            cacheWriteInputTokens: 150,
            reasoningTokens: 25,
          },
        },
      ],
      [
        { type: 'text-delta', delta: 'Your order has shipped.' },
        // This model call reports only the totals: its details are unknown, not zero.
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 1300, outputTokens: 8 },
        },
      ],
    ])
    const agent = defineAgent({ name: 'support', model, tools: [lookup], budget: { maxSteps: 3 } })

    const run = agent.run('Where is my order?')
    const perCall: Usage[] = []
    for await (const event of run) {
      if (event.type === 'usage') perCall.push(event.usage)
    }
    const result = await run.result

    expect(perCall).toEqual([
      {
        inputTokens: 1200,
        outputTokens: 40,
        cachedInputTokens: 1000,
        cacheWriteInputTokens: 150,
        reasoningTokens: 25,
      },
      { inputTokens: 1300, outputTokens: 8 },
    ])
    // A sum over model calls of which only some report a detail is a lower bound of that detail.
    expect(result.usage).toEqual({
      inputTokens: 2500,
      outputTokens: 48,
      cachedInputTokens: 1000,
      cacheWriteInputTokens: 150,
      reasoningTokens: 25,
    })
    // The share of input served from the cache is the caller's to compute, as prices are.
    expect((result.usage.cachedInputTokens ?? 0) / result.usage.inputTokens).toBe(0.4)

    // Summing usages, for instance across a conversation's runs: a detail is kept when either
    // side has it, and the totals add up as usual.
    const total = addUsage(result.usage, { inputTokens: 100, outputTokens: 10, reasoningTokens: 5 })
    expect(total).toEqual({
      inputTokens: 2600,
      outputTokens: 58,
      cachedInputTokens: 1000,
      cacheWriteInputTokens: 150,
      reasoningTokens: 30,
    })
    expect(
      addUsage({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 3, outputTokens: 4 }),
    ).toEqual({ inputTokens: 4, outputTokens: 6 })
  })
})
