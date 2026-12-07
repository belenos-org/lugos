// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What cachedModel may store and replay (ADR 0015, section 7). Pure: the core does not export its
// own JSON check, so this one is the package's.
import type { ModelStreamPart } from '@lugos/core'

/** Whether `value` is JSON data: anything `JSON.parse` returns passes, a `Date` or `NaN` does not. */
function isJson(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  return (
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.values(value).every(isJson)
  )
}

const kept: readonly unknown[] = ['stop', 'tool-calls']

/** Reads `part[name]` from a value that may not be an object. */
function field(part: unknown, name: string): unknown {
  return typeof part === 'object' && part !== null ? Reflect.get(part, name) : undefined
}

/**
 * Whether `value` is a complete reply worth replaying: an array of parts whose only `finish` or
 * `error` part is its last, a `finish` with unified `stop` or `tool-calls`, and whose every
 * `provider-data` part holds JSON data.
 */
export function isCompleteReply(value: unknown): value is readonly ModelStreamPart[] {
  if (!Array.isArray(value)) return false
  const parts: readonly unknown[] = value
  const type = (part: unknown) => field(part, 'type')
  const ends = parts.filter((part) => type(part) === 'finish' || type(part) === 'error')
  return (
    ends.length === 1 &&
    ends[0] === parts.at(-1) &&
    type(ends[0]) === 'finish' &&
    kept.includes(field(field(ends[0], 'finishReason'), 'unified')) &&
    parts.every((part) => type(part) !== 'provider-data' || isJson(field(part, 'data')))
  )
}
