// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Usage } from './usage.ts'

/**
 * The limits of one run. Token limits are totals for the whole run, checked before each model
 * call against the counted usage. lugos computes no money: a cost cap is a `beforeModel` hook.
 */
export type Budget = {
  readonly maxSteps: number
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
}

/**
 * The output-token bound of a model call whose input bound is `inputBound`: the output tokens
 * left, `Infinity` without an output limit, and 0 when the input bound exceeds the input tokens
 * left. Below 1, the model call must not start.
 */
export function outputAllowance(budget: Budget, used: Usage, inputBound: number): number {
  const { maxInputTokens, maxOutputTokens } = budget
  if (maxInputTokens !== undefined && used.inputTokens + inputBound > maxInputTokens) return 0
  return maxOutputTokens === undefined ? Infinity : maxOutputTokens - used.outputTokens
}
