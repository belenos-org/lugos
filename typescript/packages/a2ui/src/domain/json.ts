// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// JSON data as A2UI sees it: bounded nesting, JSON Pointer places and UAX #31 identifiers.
import type { JsonValue } from '@lugos/core'

export type JsonObject = { readonly [key: string]: JsonValue }

/** The deepest nesting a payload or a catalogue may have; it also bounds self-references. */
export const MAX_DEPTH = 64

/** A2UI ids and extension keys: UAX #31 identifiers (ADR 0006, section 6). */
export const IDENTIFIER = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u

export const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The table's own entry for `key`, never an inherited one. */
export const own = <T>(table: { readonly [key: string]: T }, key = ''): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined

/** The JSON Pointer of `key` under `path`, escaped as RFC 6901 requires. */
export const pointer = (path: string, key: string | number): string =>
  `${path}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`

/**
 * The place of the first value that is not plain JSON data nested at most `MAX_DEPTH` deep, or
 * undefined when there is none. A self-referencing object fails at the depth limit.
 */
export function notJsonAt(value: unknown, path = '', depth = 0): string | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return undefined
  if (typeof value === 'number') return Number.isFinite(value) ? undefined : path
  if (typeof value !== 'object' || depth >= MAX_DEPTH) return path
  const prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return path
  const entries = Array.isArray(value) ? Array.from(value.entries()) : Object.entries(value)
  for (const [key, item] of entries) {
    const place = notJsonAt(item, pointer(path, key), depth + 1)
    if (place !== undefined) return place
  }
  return undefined
}

export const isJsonObject = (value: unknown): value is JsonObject =>
  isRecord(value) && notJsonAt(value) === undefined

/** Equality of JSON values, ignoring key order. */
export const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)

const canonical = (value: unknown): string | undefined =>
  JSON.stringify(value, (_, item: unknown) =>
    isRecord(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  )
