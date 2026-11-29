// SPDX-License-Identifier: CECILL-C
import type { Money, Price } from './money.ts'
import type { Usage } from './usage.ts'

/** The limits of one run. Token limits are totals for the whole run. */
export type Budget = {
  readonly maxSteps: number
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
  readonly maxCost?: Money
}

/** What a run has consumed so far; `cost` is known when the model has a price. */
export type Spent = { readonly usage: Usage; readonly cost?: Money }

/** The cost of `usage` at `price`, whose amounts are per million tokens. */
export function costOf(usage: Usage, price: Price): Money {
  const millionths = usage.inputTokens * price.inputPerMillion
  return {
    amount: (millionths + usage.outputTokens * price.outputPerMillion) / 1_000_000,
    currency: price.currency,
  }
}

/**
 * The output-token bound of a model call whose input bound is `inputBound`: the largest integer
 * within the remaining output tokens whose worst-case cost, added to the cost so far, stays
 * within `maxCost`. It is `Infinity` when nothing limits it, and 0 when the input bound exceeds
 * the remaining input tokens. Below 1, the model call must not start.
 */
export function outputAllowance(
  budget: Budget,
  spent: Spent,
  price: Price | undefined,
  inputBound: number,
): number {
  const { maxInputTokens, maxOutputTokens, maxCost } = budget
  if (maxInputTokens !== undefined && spent.usage.inputTokens + inputBound > maxInputTokens) {
    return 0
  }
  const left = maxOutputTokens === undefined ? Infinity : maxOutputTokens - spent.usage.outputTokens
  if (maxCost === undefined || price === undefined) return left
  const already = spent.cost?.amount ?? 0
  const fits = (outputTokens: number) =>
    already + costOf({ inputTokens: inputBound, outputTokens }, price).amount <= maxCost.amount
  if (price.outputPerMillion <= 0) return fits(0) ? left : 0
  // An estimate in floating point, then exact steps against the comparison that decides.
  const cap = Math.min(left, Number.MAX_SAFE_INTEGER)
  const money = (maxCost.amount - already) * 1_000_000 - inputBound * price.inputPerMillion
  let allowed = Math.min(cap, Math.max(0, Math.floor(money / price.outputPerMillion)))
  while (allowed > 0 && !fits(allowed)) allowed--
  while (allowed < cap && fits(allowed + 1)) allowed++
  return allowed
}
