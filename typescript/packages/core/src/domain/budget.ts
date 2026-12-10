// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Usage } from './usage.ts'

/**
 * The limits of one run. Token limits are totals for the whole run, checked before each model
 * call against the counted usage. lugos computes no money: a cost cap is a `beforeModel` hook.
 * `mediaTokens` is what the input bound counts for each image or file part (default
 * `MEDIA_TOKENS`): an estimate, since an image can cost more and a long PDF much more.
 */
export type Budget = {
  readonly maxSteps: number
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
  readonly mediaTokens?: number
}

/** The input tokens a media part counts for when the budget sets no `mediaTokens`. */
export const MEDIA_TOKENS = 2000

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
