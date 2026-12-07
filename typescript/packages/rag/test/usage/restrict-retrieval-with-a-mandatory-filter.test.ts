// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make sure a retrieval only ever returns passages the user may read.
// The guide builds a mandatory filter from the run's context, the caller's workspace:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#the-steps
// These tests show that the filter holds even when the vector store ignores it, when the caller
// adds clauses, when the filter object changes later, and when the context is missing.
import type { Filter, FilterClause, JsonValue, VectorHit, VectorPort } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { type MandatoryFilter, retriever } from '@lugos/rag'
import { hashEmbedder, seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

/** A faulty vector store adapter: it ignores the filter and `topK`, and records each filter. */
function storeIgnoringFilters(hits: readonly VectorHit[]): VectorPort & { filters: Filter[] } {
  const filters: Filter[] = []
  return {
    filters,
    async replaceDocument() {},
    async fingerprint() {
      return undefined
    },
    async deleteDocument() {},
    async query({ filter }) {
      filters.push(filter)
      return hits
    },
  }
}

const embedder = hashEmbedder({ dimensions: 8 })

describe('restrict retrieval with a mandatory filter', () => {
  it('FR-R1: given 500 seeded cases of mandatory and caller filters (conflicting keys, __proto__, missing keys, null values) over a vector port that ignores filters, and an empty mandatory filter, when the retriever runs or is created, then every returned passage satisfies every mandatory clause and the empty mandatory filter throws LugosConfigError', async () => {
    type Metadata = { readonly [key: string]: JsonValue }
    // The rule, written out: every key of every clause is an own key of the metadata, with a
    // strictly equal value.
    const holds = (metadata: Metadata, filter: readonly FilterClause[]) =>
      filter.every((clause) =>
        Object.entries(clause).every(
          ([key, value]) => Object.hasOwn(metadata, key) && metadata[key] === value,
        ),
      )
    const sameClause = (a: FilterClause, b: FilterClause | undefined) =>
      b !== undefined &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((key) => Object.hasOwn(b, key) && a[key] === b[key])

    const random = seededRandom(20261130)
    const keys = ['status', 'tenant', '__proto__', 'lang']
    const values = ['published', 'draft', null, 0, false]
    const clause = (): FilterClause =>
      Object.fromEntries(
        Array.from({ length: random.int(1, 2) }, () => [random.pick(keys), random.pick(values)]),
      )
    const leaks: string[] = []
    const misrouted: string[] = []
    let offered = 0
    let returned = 0

    for (let index = 0; index < 500; index++) {
      const hits: VectorHit[] = Array.from({ length: 12 }, (_, at) => ({
        id: `doc-${at}#0`,
        documentId: `doc-${at}`,
        content: `Passage ${at}.`,
        metadata: Object.fromEntries(
          keys.flatMap((key) => (random.next() < 0.8 ? [[key, random.pick(values)]] : [])),
        ),
        similarity: random.next(),
      }))
      const mandatory = Array.from({ length: random.int(1, 2) }, clause)
      const filter = Array.from({ length: random.int(0, 2) }, clause)
      const vectors = storeIgnoringFilters(hits)
      const search = retriever({
        embedder,
        vectors,
        mandatoryFilter: mandatory,
        topK: random.int(1, 12),
      })

      const { passages } = await search.retrieve('Which passage?', { filter })

      offered += hits.filter((candidate) => !holds(candidate.metadata, mandatory)).length
      returned += passages.length
      for (const passage of passages) {
        const source = hits.find((candidate) => candidate.id === passage.id)
        if (source === undefined || !holds(source.metadata, mandatory)) {
          leaks.push(`case ${index}: ${passage.id} breaks ${JSON.stringify(mandatory)}`)
        }
      }
      // The store receives the mandatory clauses first, then the caller's, never merged.
      const sent = vectors.filters[0] ?? []
      const expected = [...mandatory, ...filter]
      if (sent.length !== expected.length || sent.some((at, i) => !sameClause(at, expected[i]))) {
        misrouted.push(`case ${index}: the store did not receive the concatenated clauses`)
      }
    }

    expect(leaks).toEqual([])
    expect(misrouted).toEqual([])
    expect(offered).toBeGreaterThan(500) // the store did offer passages to leak
    expect(returned).toBeGreaterThan(50) // and the retriever did return passages

    const vectors = storeIgnoringFilters([])
    expect(() => retriever({ embedder, vectors, mandatoryFilter: [], topK: 3 })).toThrow(
      LugosConfigError,
    )
    expect(() => retriever({ embedder, vectors, mandatoryFilter: [{}], topK: 3 })).toThrow(
      LugosConfigError,
    )
  })

  it("given one retriever shared by all tenants, its mandatory filter computed from the caller's context, when tenants a, b and a again retrieve, then each gets only its own passages; without a context, or when the function returns an empty filter, the retrieval rejects with LugosConfigError", async () => {
    type Tenant = { readonly tenant: string }
    const vectors = storeIgnoringFilters([
      { id: 'a#0', documentId: 'a', content: 'A.', metadata: { tenant: 'a' }, similarity: 0.9 },
      { id: 'b#0', documentId: 'b', content: 'B.', metadata: { tenant: 'b' }, similarity: 0.8 },
    ])
    const byTenant: MandatoryFilter<Tenant> = ({ tenant }) => [{ tenant }]
    const search = retriever<Tenant>({ embedder, vectors, mandatoryFilter: byTenant, topK: 5 })

    // One retriever for the whole application: each retrieval applies its own caller's filter.
    const idsFor = async (tenant: string) =>
      (await search.retrieve('Anything?', { context: { tenant } })).passages.map(
        (passage) => passage.id,
      )
    expect(await idsFor('a')).toEqual(['a#0'])
    expect(await idsFor('b')).toEqual(['b#0'])
    expect(await idsFor('a')).toEqual(['a#0'])

    await expect(search.retrieve('Anything?')).rejects.toThrow(LugosConfigError)
    const nobody = retriever<Tenant>({ embedder, vectors, mandatoryFilter: () => [], topK: 5 })
    await expect(nobody.retrieve('Anything?', { context: { tenant: 'a' } })).rejects.toThrow(
      LugosConfigError,
    )
    // The store saw each tenant's clause in turn; the failed retrievals queried nothing.
    expect(vectors.filters).toEqual([[{ tenant: 'a' }], [{ tenant: 'b' }], [{ tenant: 'a' }]])
  })

  it('given a fixed mandatory filter whose object the application changes after creating the retriever, when it retrieves, then the retriever still applies the filter it was given', async () => {
    const vectors = storeIgnoringFilters([
      {
        id: 'p#0',
        documentId: 'p',
        content: 'P.',
        metadata: { status: 'published' },
        similarity: 0.9,
      },
      { id: 'd#0', documentId: 'd', content: 'D.', metadata: { status: 'draft' }, similarity: 0.8 },
    ])
    const clause: { status: string } = { status: 'published' }
    const search = retriever({ embedder, vectors, mandatoryFilter: [clause], topK: 5 })

    clause.status = 'draft'
    const { passages } = await search.retrieve('Anything?')

    expect(passages.map((passage) => passage.id)).toEqual(['p#0'])
  })
})
