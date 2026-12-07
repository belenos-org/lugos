// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage as a wire format reports it: the totals and the detail counts it sends (ADR 0015, §4).
import type { ReportedUsage } from '@lugos/core'
import { isRecord } from './errors.ts'

const KEYS = [
  'inputTokens',
  'outputTokens',
  'cachedInputTokens',
  'cacheWriteInputTokens',
  'reasoningTokens',
] as const

/** The field `key` of `value` when it is an object; a `null` detail object gives undefined. */
export const fieldOf = (value: unknown, key: string): unknown =>
  isRecord(value) ? value[key] : undefined

/**
 * The counts that are numbers, each under its `Usage` name: a count that is absent or `null` is
 * unknown and left out. Undefined when neither total is a number.
 */
export function reportedUsage(
  counts: {
    readonly [K in (typeof KEYS)[number]]?: unknown
  },
): ReportedUsage | undefined {
  const usage: { -readonly [K in keyof ReportedUsage]: number } = {}
  for (const key of KEYS) {
    const value = counts[key]
    if (typeof value === 'number') usage[key] = value
  }
  return usage.inputTokens === undefined && usage.outputTokens === undefined ? undefined : usage
}
