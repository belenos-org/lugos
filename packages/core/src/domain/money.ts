// SPDX-License-Identifier: CECILL-C
import { LugosConfigError } from './errors.ts'

/** An amount in one currency, for example `{ amount: 0.02, currency: 'EUR' }`. */
export type Money = {
  readonly amount: number
  readonly currency: string
}

/** The caller's prices for one model, per million input and output tokens. */
export type Price = {
  readonly currency: string
  readonly inputPerMillion: number
  readonly outputPerMillion: number
}

/** Prices keyed by `ModelPort.id`. lugos ships no prices. */
export type PriceTable = { readonly [modelId: string]: Price }

/** Adds two amounts. Mixing currencies is a configuration error. */
export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) {
    throw new LugosConfigError(`cannot add ${a.currency} and ${b.currency}`)
  }
  return { amount: a.amount + b.amount, currency: a.currency }
}
