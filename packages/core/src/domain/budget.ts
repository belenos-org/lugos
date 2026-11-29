// SPDX-License-Identifier: CECILL-C
import type { Money } from './money.ts'

/** The limits of one run. Token limits are totals for the whole run. */
export type Budget = {
  readonly maxSteps: number
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
  readonly maxCost?: Money
}
