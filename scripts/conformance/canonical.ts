// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference's RFC 8785 canonicalizer (ADR 0018, section 3): object keys sorted by UTF-16
// code units, no whitespace, strings and numbers as ECMAScript's `JSON.stringify` writes them.
// The text is built directly, never through an intermediate object, because a JavaScript object
// enumerates integer-like keys first whatever their insertion order.

/** The RFC 8785 text of a JSON value; a property whose value is `undefined` is omitted. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`canonical JSON: ${value} is not a finite number`)
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalize(item))).join(',')}]`
  }
  if (typeof value === 'object') {
    const members = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
    return `{${members.join(',')}}`
  }
  throw new Error(`canonical JSON: a ${typeof value} has no JSON text`)
}
