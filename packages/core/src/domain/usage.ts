// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

/**
 * Tokens consumed by one model call or summed over a run. `estimated` is set when a count was not
 * reported, or was not a non-negative integer, and its worst case was charged instead; a sum is
 * estimated when any term is.
 */
export type Usage = {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly estimated?: boolean
}

/** Usage as a provider reports it in a `finish` part: either count may be missing. */
export type ReportedUsage = {
  readonly inputTokens?: number
  readonly outputTokens?: number
}

export const zeroUsage: Usage = { inputTokens: 0, outputTokens: 0 }

export function addUsage(a: Usage, b: Usage): Usage {
  const sum = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  }
  return a.estimated === true || b.estimated === true ? { ...sum, estimated: true } : sum
}
