// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure retrieval rules: mandatory filter checks, clause concatenation and passage selection.
import type { VectorHit } from '@lugos/core'
import { LugosConfigError, matchesFilter } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkMandatory, combine, select } from '../../src/domain/filter.ts'

const hit = (id: string, similarity: number, metadata: VectorHit['metadata']): VectorHit => ({
  id,
  documentId: id,
  content: id,
  metadata,
  similarity,
})

describe('checkMandatory', () => {
  it('refuses an empty filter or an empty clause and copies a valid one', () => {
    expect(() => checkMandatory([])).toThrow(LugosConfigError)
    expect(() => checkMandatory([{ status: 'published' }, {}])).toThrow(LugosConfigError)
    const filter = [{ status: 'published' }]
    expect(checkMandatory(filter)).toEqual(filter)
    expect(checkMandatory(filter)).not.toBe(filter)
  })

  it('keeps its own copy of each clause, so a later change by the caller does not reach it', () => {
    const clause: Record<string, string> = { status: 'published' }
    const checked = checkMandatory([clause])
    delete clause.status
    expect(checked).toEqual([{ status: 'published' }])
    expect(checked.every((copy) => Object.isFrozen(copy))).toBe(true)
  })
})

describe('combine', () => {
  it('concatenates the clauses, mandatory first, so a conflicting key matches nothing', () => {
    const mandatory = [{ status: 'published' }]
    const extra = [{ status: 'draft' }]
    const combined = combine(mandatory, extra)
    expect(combined).toHaveLength(2)
    expect(combined[0]).toBe(mandatory[0])
    expect(combined[1]).toBe(extra[0])
    expect(matchesFilter({ status: 'published' }, combined)).toBe(false)
    expect(matchesFilter({ status: 'draft' }, combined)).toBe(false)
  })

  it('keeps a __proto__ key as its own clause instead of a prototype', () => {
    const extra = [JSON.parse('{"__proto__": "x"}')]
    const combined = combine([{ status: 'published' }], extra)
    expect(Object.hasOwn(combined[1] ?? {}, '__proto__')).toBe(true)
    expect(matchesFilter({ status: 'published' }, combined)).toBe(false)
    expect(matchesFilter(JSON.parse('{"status":"published","__proto__":"x"}'), combined)).toBe(true)
  })
})

describe('select', () => {
  const options = {
    topK: 5,
    minSimilarity: undefined,
    sourceKeys: ['title', 'absent', '__proto__'],
  }

  it('drops hits that fail the filter and exposes only the own source keys present', () => {
    const passages = select(
      [
        hit('a', 0.5, { status: 'published', title: 'A', secret: 's' }),
        hit('b', 0.9, { status: 'draft', title: 'B' }),
        hit('c', 0.7, { title: 'C' }),
      ],
      [{ status: 'published' }],
      options,
    )
    expect(passages).toEqual({
      abstain: false,
      passages: [
        { id: 'a', documentId: 'a', content: 'a', similarity: 0.5, source: { title: 'A' } },
      ],
    })
  })

  it('abstains on no hits, and keeps a hit exactly at minSimilarity', () => {
    expect(select([], [{ s: 1 }], options)).toEqual({ abstain: true, passages: [] })
    const exact = select([hit('a', 0.8, { s: 1 })], [{ s: 1 }], { ...options, minSimilarity: 0.8 })
    expect(exact.passages.map((passage) => passage.id)).toEqual(['a'])
  })

  it('orders equal similarities by id whatever the input order', () => {
    const hits = ['c', 'a', 'b', 'a2'].map((id) => hit(id, 0.5, { s: 1 }))
    const ids = (list: VectorHit[]) =>
      select(list, [{ s: 1 }], options).passages.map((passage) => passage.id)
    expect(ids(hits)).toEqual(['a', 'a2', 'b', 'c'])
    expect(ids([...hits].reverse())).toEqual(['a', 'a2', 'b', 'c'])
  })
})
