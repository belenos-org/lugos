// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// matchesFilter: own keys, strict equality, a missing key never matches (ADR 0004, section 3).
import { describe, expect, it } from 'vitest'
import { matchesFilter } from '../../src/index.ts'

describe('matchesFilter', () => {
  const metadata = { status: 'published', lang: 'fr', year: 2026, pinned: false, editor: null }

  it('holds when every key of every clause has a strictly equal own value', () => {
    expect(matchesFilter(metadata, [{ status: 'published', lang: 'fr' }, { year: 2026 }])).toBe(
      true,
    )
    expect(matchesFilter(metadata, [{ pinned: false, editor: null }])).toBe(true)
  })

  it('fails when one clause fails, a value differs or only loosely equals', () => {
    expect(matchesFilter(metadata, [{ status: 'published' }, { lang: 'en' }])).toBe(false)
    expect(matchesFilter(metadata, [{ status: 'draft' }])).toBe(false)
    expect(matchesFilter(metadata, [{ year: '2026' }])).toBe(false)
    expect(matchesFilter(metadata, [{ pinned: 0 }])).toBe(false)
    expect(matchesFilter(metadata, [{ editor: false }])).toBe(false)
  })

  it('never matches a missing key, not even with null or against an undefined value', () => {
    expect(matchesFilter(metadata, [{ section: null }])).toBe(false)
    expect(matchesFilter({ section: undefined }, [{ section: null }])).toBe(false)
  })

  it('reads own keys only, so __proto__ and inherited keys never match', () => {
    const proto = Object.fromEntries([['__proto__', 'x']])
    expect(Object.hasOwn(proto, '__proto__')).toBe(true)
    expect(matchesFilter(metadata, [proto])).toBe(false)
    expect(matchesFilter({ ['__proto__']: 'x', status: 'published' }, [proto])).toBe(true)
    const inherited: { readonly [key: string]: string } = Object.create({ status: 'published' })
    expect(matchesFilter(inherited, [{ status: 'published' }])).toBe(false)
  })

  it("holds for an empty filter and an empty clause: failing closed is the caller's check", () => {
    expect(matchesFilter(metadata, [])).toBe(true)
    expect(matchesFilter({}, [{}])).toBe(true)
  })
})
