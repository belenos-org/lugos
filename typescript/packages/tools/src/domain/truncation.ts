// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The result size cap (ADR 0004, section 2): a result whose JSON text is too large becomes a
// valid JSON replacement whose serialized form stays within the cap.

/** What replaces a result whose JSON text exceeds `maxResultBytes`. */
export type TruncatedResult = {
  readonly truncated: true
  /** The UTF-8 byte length of the result's JSON text. */
  readonly originalBytes: number
  /** A prefix of the result's JSON text that never splits a character. */
  readonly preview: string
}

const encoder = new TextEncoder()

/** The UTF-8 byte length of a text. */
export function utf8Length(text: string): number {
  return encoder.encode(text).length
}

const replacement = (originalBytes: number, preview: string): TruncatedResult => ({
  truncated: true,
  originalBytes,
  preview,
})

const serializedLength = (result: TruncatedResult): number => utf8Length(JSON.stringify(result))

/**
 * The smallest valid `maxResultBytes`: the serialized replacement with an empty preview and the
 * longest `originalBytes` a result can have, so every replacement fits the cap.
 */
export const minimumResultBytes: number = serializedLength(replacement(Number.MAX_SAFE_INTEGER, ''))

/** `end`, moved back one code unit when it would split a surrogate pair. */
function boundary(text: string, end: number): number {
  const unit = text.charCodeAt(end - 1)
  return end < text.length && unit >= 0xd800 && unit <= 0xdbff ? end - 1 : end
}

/**
 * The replacement of `json`, whose preview is the longest prefix that keeps the serialized
 * replacement within `maxBytes` (at least `minimumResultBytes`). Escapes count at their
 * serialized size, so quote- and backslash-heavy text is covered.
 */
export function truncate(json: string, maxBytes: number): TruncatedResult {
  const originalBytes = utf8Length(json)
  const fits = (end: number) =>
    serializedLength(replacement(originalBytes, json.slice(0, end))) <= maxBytes
  // A preview costs at least its raw UTF-8 bytes, so the raw prefix that fits the room left by
  // an empty preview bounds the search; encodeInto never splits a character.
  const room = maxBytes - serializedLength(replacement(originalBytes, ''))
  let low = 0
  let high = encoder.encodeInto(json, new Uint8Array(room)).read
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(boundary(json, middle))) low = middle
    else high = middle - 1
  }
  return replacement(originalBytes, json.slice(0, boundary(json, low)))
}
