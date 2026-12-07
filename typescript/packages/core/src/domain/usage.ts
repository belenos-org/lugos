// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

/**
 * Tokens consumed by one model call or summed over a run. `estimated` is set when a count was not
 * reported, or was not a non-negative integer, and its worst case was charged instead; a sum is
 * estimated when any term is. The detail counts are subsets of the totals: cache reads and writes
 * of `inputTokens`, reasoning of `outputTokens`. A detail is absent when it is unknown, and is never
 * estimated; a sum over model calls of which only some report it is a lower bound.
 */
export type Usage = {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number
  readonly cacheWriteInputTokens?: number
  readonly reasoningTokens?: number
  readonly estimated?: boolean
}

/** Usage as a provider reports it in a `finish` part: any count may be missing. */
export type ReportedUsage = Partial<Omit<Usage, 'estimated'>>

/** The detail counts of `Usage`, in the order they are copied and summed. */
export const usageDetails = [
  'cachedInputTokens',
  'cacheWriteInputTokens',
  'reasoningTokens',
] as const

export const zeroUsage: Usage = { inputTokens: 0, outputTokens: 0 }

/** Sums two usages; a detail count is summed when either side has it, the other counting 0. */
export function addUsage(a: Usage, b: Usage): Usage {
  const sum: { -readonly [K in keyof Usage]: Usage[K] } = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  }
  for (const key of usageDetails) {
    if (a[key] !== undefined || b[key] !== undefined) sum[key] = (a[key] ?? 0) + (b[key] ?? 0)
  }
  if (a.estimated === true || b.estimated === true) sum.estimated = true
  return sum
}
