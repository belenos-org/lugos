// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The result size cap: the replacement fits, is maximal and never splits a character. Internal:
// it keeps src/domain/truncation.ts covered, which the usage tests (run against dist/) do not.
import { describe, expect, it } from 'vitest'
import { minimumResultBytes, truncate, utf8Length } from '../../src/domain/truncation.ts'

/** True when the text holds no lone surrogate, so no character was split. */
const wellFormed = (text: string): boolean =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

const texts = [
  'plain ascii text '.repeat(40),
  'é🎭字'.repeat(120),
  '"\\\n\t\u0001\u001f'.repeat(120),
  '🎭'.repeat(300),
  'a🎭"\\é'.repeat(100),
]

describe('truncate', () => {
  it('keeps the longest well-formed prefix whose serialized replacement fits the cap', () => {
    for (const text of texts) {
      const json = JSON.stringify(text)
      for (let cap = minimumResultBytes; cap < 260; cap += 7) {
        const result = truncate(json, cap)
        expect(result.originalBytes).toBe(utf8Length(json))
        expect(json.startsWith(result.preview)).toBe(true)
        expect(wellFormed(result.preview)).toBe(true)
        expect(utf8Length(JSON.stringify(result))).toBeLessThanOrEqual(cap)
        const rest = json.slice(result.preview.length)
        const next = rest.codePointAt(0)
        if (next !== undefined) {
          const longer = { ...result, preview: result.preview + String.fromCodePoint(next) }
          expect(utf8Length(JSON.stringify(longer))).toBeGreaterThan(cap)
        }
      }
    }
  })
})
