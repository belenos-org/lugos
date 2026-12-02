// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it, vi } from 'vitest'
import type { Budget, ModelPort, Tool } from '../../src/index.ts'

const model: ModelPort = {
  id: 'test:model',
  async *stream() {},
}

describe('agent configuration', () => {
  it('FR-C4: given limits that are not a positive integer number of steps or non-negative integer token counts, when defineAgent is called, then it throws LugosConfigError, and importing the package and defining an agent add no globalThis key, start no timer and call no fetch', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const spies = [
      vi.spyOn(globalThis, 'setTimeout'),
      vi.spyOn(globalThis, 'setInterval'),
      vi.spyOn(globalThis, 'fetch'),
    ]

    const { defineAgent, LugosConfigError } = await import('../../src/index.ts')
    for (const budget of [
      { maxSteps: 0 },
      { maxSteps: 1, maxInputTokens: -1 },
      { maxSteps: 1, maxOutputTokens: 1.5 },
    ]) {
      expect(() => defineAgent({ name: 'a', model, budget })).toThrow(LugosConfigError)
    }
    const agent = defineAgent({ name: 'a', model, budget: { maxSteps: 1, maxOutputTokens: 100 } })

    expect(agent.name).toBe('a')
    expect(Reflect.ownKeys(globalThis)).toEqual(keys)
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })

  it('given a budget whose maxSteps is not a positive integer or whose token limits are not non-negative integers, when defineAgent is called, then it throws LugosConfigError with code config_invalid', async () => {
    const { defineAgent, LugosConfigError } = await import('../../src/index.ts')
    const invalid: readonly Budget[] = [
      { maxSteps: Number.NaN },
      { maxSteps: Infinity },
      { maxSteps: 0 },
      { maxSteps: -1 },
      { maxSteps: 1.5 },
      ...[Number.NaN, Infinity, -1, 2.5].flatMap((tokens) => [
        { maxSteps: 1, maxInputTokens: tokens },
        { maxSteps: 1, maxOutputTokens: tokens },
      ]),
    ]
    for (const budget of invalid) {
      let error: unknown
      try {
        defineAgent({ name: 'a', model, budget })
      } catch (caught) {
        error = caught
      }
      expect(error, String(Object.values(budget))).toBeInstanceOf(LugosConfigError)
      expect(error).toMatchObject({ code: 'config_invalid' })
    }
    const edge = { maxSteps: 1, maxInputTokens: 0, maxOutputTokens: 0 }
    expect(defineAgent({ name: 'a', model, budget: edge }).name).toBe('a')
  })

  it('FR-MD2: given defineAgent with two tools named publish, and with distinct names, when the agents are defined, then the first throws LugosConfigError naming publish and the second is defined', async () => {
    const { defineAgent, LugosConfigError } = await import('../../src/index.ts')
    const tool = (name: string): Tool => ({
      name,
      description: `The ${name} tool.`,
      inputSchema: { type: 'object' },
      effect: 'external',
      execute: () => name,
    })
    const budget = { maxSteps: 1 }
    const twice = () =>
      defineAgent({
        name: 'a',
        model,
        budget,
        tools: [tool('publish'), tool('look'), tool('publish')],
      })
    expect(twice).toThrow(LugosConfigError)
    expect(twice).toThrow(/publish/)
    const distinct = defineAgent({
      name: 'a',
      model,
      budget,
      tools: [tool('publish'), tool('look')],
    })
    expect(distinct.name).toBe('a')
  })
})
