// SPDX-License-Identifier: CECILL-C
import { describe, expect, it, vi } from 'vitest'
import type { ModelPort } from '../../src/index.ts'

const model: ModelPort = {
  id: 'test:priced',
  async *stream() {},
}
const eur = (amount: number) => ({ amount, currency: 'EUR' })

describe('agent configuration', () => {
  it('FR-C4: given maxCost without a price for model.id or with a different currency, when defineAgent is called, then it throws LugosConfigError, and importing the package and defining an agent add no globalThis key, start no timer and call no fetch', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const spies = [
      vi.spyOn(globalThis, 'setTimeout'),
      vi.spyOn(globalThis, 'setInterval'),
      vi.spyOn(globalThis, 'fetch'),
    ]

    const { defineAgent, LugosConfigError } = await import('../../src/index.ts')
    const budget = { maxSteps: 1, maxCost: eur(0.02) }
    expect(() => defineAgent({ name: 'a', model, budget })).toThrow(LugosConfigError)
    expect(() =>
      defineAgent({ name: 'a', model, budget, prices: { 'test:other': price('EUR') } }),
    ).toThrow(LugosConfigError)
    expect(() =>
      defineAgent({ name: 'a', model, budget, prices: { 'test:priced': price('USD') } }),
    ).toThrow(LugosConfigError)
    const agent = defineAgent({ name: 'a', model, budget, prices: { 'test:priced': price('EUR') } })

    expect(agent.name).toBe('a')
    expect(Reflect.ownKeys(globalThis)).toEqual(keys)
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })
})

function price(currency: string) {
  return { currency, inputPerMillion: 0.1, outputPerMillion: 0.3 }
}
