// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG3, the reference's part: both TypeScript canonical forms against `fixtures/jcs.json`.
// `canonical` of `@lugos/testing` is not exported by an entry point, so it is imported from its
// module (ADR 0018, section 3).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonical } from '../../../typescript/packages/testing/src/store-contracts.ts'
import { canonicalize } from '../../conformance/canonical.ts'
import { JCS_CASES, type JcsCase } from '../../conformance/jcs.ts'

const root = join(import.meta.dirname, '../../..')
const fixture: { cases: JcsCase[] } = JSON.parse(
  readFileSync(join(root, 'conformance/fixtures/jcs.json'), 'utf8'),
)

/**
 * The cases on which the internal `canonical` of `@lugos/testing` is not RFC 8785: it rebuilds each
 * object, and a JavaScript object enumerates integer-like keys first, in numeric order, whatever
 * the sort. The reference is frozen at the pin (FR-LANG0), so the difference is recorded here and
 * in decisions.md (4 Dec, "M15 T2", point 1), not fixed in place. Every
 * comparison that form makes is between two values it writes itself, so its order only has to be
 * stable, which it is; the cross-language form is `canonical.ts`.
 */
const TESTING_FORM_DIFFERS = [
  'RFC 8785 section 3.2.3: keys sorted by UTF-16 code units',
  'integer-like keys sort as strings, not as numbers',
]
const hasIntegerLikeKey = (value: unknown): boolean =>
  value !== null &&
  typeof value === 'object' &&
  Object.entries(value).some(
    ([key, item]) =>
      (!Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key)) || hasIntegerLikeKey(item),
  )

describe('canonical JSON', () => {
  it('FR-LANG3: given conformance/fixtures/jcs.json with the RFC 8785 examples and the listed number, string and key cases, when scripts/conformance/canonical.ts and the internal canonical of @lugos/testing run on every input, then each output of canonical.ts equals the case canonical text byte for byte, and so does each output of the testing form except on the cases with integer-like keys, where it differs, as recorded', () => {
    const names = fixture.cases.map((entry) => entry.name)
    expect(names).toEqual(JCS_CASES.map((entry) => entry.name))
    for (const fragment of ['RFC 8785 section 3.2.2.3', 'RFC 8785 section 3.2.3', '1e20', '1e21']) {
      expect(
        names.some((name) => name.includes(fragment)),
        fragment,
      ).toBe(true)
    }
    for (const fragment of ['1e-7', '-0', '0.1 + 0.2', '100.0', '2^53', 'U+2028', 'Plane']) {
      expect(
        names.some((name) => name.includes(fragment)),
        fragment,
      ).toBe(true)
    }
    const wrong: string[] = []
    const testingDiffers: string[] = []
    for (const { name, input, canonical: expected } of fixture.cases) {
      const value: unknown = JSON.parse(input)
      if (canonicalize(value) !== expected)
        wrong.push(`canonical.ts: ${name}: ${canonicalize(value)}`)
      if (canonical(value) !== expected) testingDiffers.push(name)
    }
    expect(wrong).toEqual([])
    expect(testingDiffers).toEqual(TESTING_FORM_DIFFERS)
    expect(
      fixture.cases
        .filter(({ input }) => hasIntegerLikeKey(JSON.parse(input)))
        .map(({ name }) => name),
    ).toEqual(TESTING_FORM_DIFFERS)
  })

  it('refuses a value that has no JSON text: a non-finite number', () => {
    expect(() => canonicalize({ a: Number.NaN })).toThrow(/finite/)
    expect(() => canonicalize([Number.POSITIVE_INFINITY])).toThrow(/finite/)
  })
})
