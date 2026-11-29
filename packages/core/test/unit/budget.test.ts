// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { Budget, Spent } from '../../src/domain/budget.ts'
import { costOf, outputAllowance } from '../../src/domain/budget.ts'
import { seeded } from '../support/seeded.ts'

const eur = (amount: number) => ({ amount, currency: 'EUR' })
const price = { currency: 'EUR', inputPerMillion: 0.15, outputPerMillion: 0.6 }
const nothing: Spent = { usage: { inputTokens: 0, outputTokens: 0 } }

describe('costOf', () => {
  it('prices input and output tokens per million', () => {
    expect(costOf({ inputTokens: 10, outputTokens: 5 }, price)).toEqual(
      eur((10 * 0.15 + 5 * 0.6) / 1_000_000),
    )
  })
})

describe('outputAllowance', () => {
  it.each([
    ['no limit', { maxSteps: 1 }, nothing, 100, Infinity],
    ['remaining output tokens', { maxSteps: 1, maxOutputTokens: 100 }, spent(0, 60), 100, 40],
    ['spent output tokens', { maxSteps: 1, maxOutputTokens: 100 }, spent(0, 100), 100, 0],
    ['overspent output tokens', { maxSteps: 1, maxOutputTokens: 10 }, spent(0, 12), 1, -2],
    ['input that fits exactly', { maxSteps: 1, maxInputTokens: 150 }, spent(50, 0), 100, Infinity],
    ['input one token over', { maxSteps: 1, maxInputTokens: 150 }, spent(51, 0), 100, 0],
  ] satisfies [string, Budget, Spent, number, number][])(
    '%s',
    (_, budget, used, bound, expected) => {
      expect(outputAllowance(budget, used, price, bound)).toBe(expected)
    },
  )

  it('ignores maxCost without a price and allows any output when output is free', () => {
    const budget = { maxSteps: 1, maxCost: eur(1) }
    expect(outputAllowance(budget, nothing, undefined, 100)).toBe(Infinity)
    const free = { ...price, inputPerMillion: 1_000_000, outputPerMillion: 0 }
    expect(outputAllowance(budget, nothing, free, 1)).toBe(Infinity)
    expect(outputAllowance(budget, nothing, free, 2)).toBe(0)
  })

  it('returns the largest bound whose worst-case cost fits, on seeded generated cases', () => {
    const random = seeded(7)
    for (let index = 0; index < 500; index++) {
      const tokenPrice = {
        currency: 'EUR',
        inputPerMillion: random.int(0, 10_000) / 1000,
        outputPerMillion: random.int(1, 50_000) / 1000,
      }
      const maxCost = random.int(0, 100_000) / 1e7
      const used: Spent = {
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: eur(random.int(0, 100_000) / 1e7),
      }
      const bound = random.int(1, 5000)
      const maxOutputTokens = random.chance(0.5) ? random.int(0, 4000) : undefined
      const budget: Budget = {
        maxSteps: 1,
        maxCost: eur(maxCost),
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      }
      const fits = (n: number) =>
        (used.cost?.amount ?? 0) +
          costOf({ inputTokens: bound, outputTokens: n }, tokenPrice).amount <=
        maxCost

      const allowed = outputAllowance(budget, used, tokenPrice, bound)

      const label = JSON.stringify({ tokenPrice, maxCost, used, bound, maxOutputTokens })
      if (allowed >= 1) {
        expect(fits(allowed), label).toBe(true)
        if (allowed !== maxOutputTokens) expect(fits(allowed + 1), label).toBe(false)
      } else expect(fits(1) && (maxOutputTokens ?? 1) >= 1, label).toBe(false)
    }
  })
})

function spent(inputTokens: number, outputTokens: number): Spent {
  return { usage: { inputTokens, outputTokens } }
}
