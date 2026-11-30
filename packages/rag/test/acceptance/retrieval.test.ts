// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The retriever and the retrieval tool (ADR 0004, section 3): FR-R1 to FR-R3.
import type { FilterClause, JsonValue, VectorHit } from '@lugos/core'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fakeModel, fixedClock, hashEmbedder, seededRandom, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { indexDocuments, retrievalTool, retriever } from '../../src/index.ts'
import {
  collect,
  filterIgnoringVectors,
  recordingVectors,
  results,
  textTurn,
  toolTurn,
} from '../support/doubles.ts'

type Metadata = { readonly [key: string]: JsonValue }

/** An oracle written apart from `matchesFilter`: every own key of every clause is an own key
 * of the metadata with a strictly equal value. */
const holds = (metadata: Metadata, filter: readonly FilterClause[]) =>
  filter.every((clause) =>
    Object.entries(clause).every(
      ([key, value]) =>
        Object.getOwnPropertyNames(metadata).includes(key) && metadata[key] === value,
    ),
  )

/** The same keys with the same values: the retriever may pass its own copy of a clause. */
const sameClause = (a: FilterClause, b: FilterClause | undefined): boolean =>
  b !== undefined &&
  Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every((key) => Object.hasOwn(b, key) && a[key] === b[key])

describe('retriever', () => {
  it('FR-R1: given 500 seeded cases of mandatory and caller filters (conflicting keys, __proto__, missing keys, null values) over a vector port that ignores filters, and an empty mandatory filter, when the retriever runs or is created, then every returned passage satisfies every mandatory clause and the empty mandatory filter throws LugosConfigError', async () => {
    const random = seededRandom(20261130)
    const keys = ['status', 'tenant', '__proto__', 'lang']
    const values = ['published', 'draft', null, 0, false]
    const clause = (): FilterClause =>
      Object.fromEntries(
        Array.from({ length: random.int(1, 2) }, () => [random.pick(keys), random.pick(values)]),
      )
    const embedder = hashEmbedder({ dimensions: 8 })
    const violations: string[] = []
    const reorderings: string[] = []
    let returned = 0
    let leaksOffered = 0

    for (let index = 0; index < 500; index++) {
      const hits: VectorHit[] = Array.from({ length: 12 }, (_, hit) => ({
        id: `doc-${hit}#0`,
        documentId: `doc-${hit}`,
        content: `Passage ${hit}.`,
        metadata: Object.fromEntries(
          keys.flatMap((key) => (random.next() < 0.8 ? [[key, random.pick(values)]] : [])),
        ),
        similarity: random.next(),
      }))
      const mandatory = Array.from({ length: random.int(1, 2) }, clause)
      const filter = Array.from({ length: random.int(0, 2) }, clause)
      const topK = random.int(1, 12)
      const vectors = filterIgnoringVectors(hits)
      const search = retriever({ embedder, vectors, mandatoryFilter: mandatory, topK })
      const { passages } = await search.retrieve('Which passage?', { filter })

      leaksOffered += hits.filter((hit) => !holds(hit.metadata, mandatory)).length
      returned += passages.length
      for (const passage of passages) {
        const hit = hits.find((candidate) => candidate.id === passage.id)
        if (hit === undefined || !holds(hit.metadata, mandatory)) {
          violations.push(`case ${index}: ${passage.id} breaks ${JSON.stringify(mandatory)}`)
        }
      }
      const sent = vectors.filters[0] ?? []
      const expected = [...mandatory, ...filter]
      if (
        sent.length !== expected.length ||
        sent.some((sentClause, at) => !sameClause(sentClause, expected[at]))
      ) {
        reorderings.push(`case ${index}: the port did not receive the concatenated clauses`)
      }
    }

    expect(violations).toEqual([])
    expect(reorderings).toEqual([])
    expect(leaksOffered).toBeGreaterThan(500)
    expect(returned).toBeGreaterThan(50)

    const vectors = filterIgnoringVectors([])
    expect(() => retriever({ embedder, vectors, mandatoryFilter: [], topK: 3 })).toThrow(
      LugosConfigError,
    )
    expect(() => retriever({ embedder, vectors, mandatoryFilter: [{}], topK: 3 })).toThrow(
      LugosConfigError,
    )
  })

  it('FR-R2: given a mandatory { status: published } and a model filter { status: draft }, when the retrieval tool runs, then no passage is returned and the result abstains', async () => {
    const embedder = hashEmbedder({ dimensions: 64 })
    const vectors = recordingVectors()
    await indexDocuments({
      embedder,
      vectors,
      chunking: { size: 200, overlap: 20 },
      documents: [
        {
          documentId: 'tides',
          text: '# Tides\n\nTides follow the Moon and the Sun.',
          metadata: { status: 'published' },
        },
        {
          documentId: 'tides-draft',
          text: '# Tides, revised\n\nTides follow the Moon, the Sun and the wind.',
          metadata: { status: 'draft' },
        },
      ],
    })
    const [vector = []] = (
      await embedder.embed({ values: ['tides moon'], signal: new AbortController().signal })
    ).embeddings
    const drafts = await vectors.query({ vector, topK: 5, filter: [{ status: 'draft' }] })
    expect(drafts.length).toBeGreaterThan(0)

    const search = retrievalTool(
      retriever({
        embedder,
        vectors,
        mandatoryFilter: [{ status: 'published' }],
        topK: 5,
        sourceKeys: ['status'],
      }),
    )
    const model = fakeModel([
      toolTurn(
        [search.name, JSON.stringify({ query: 'tides moon', filter: { status: 'draft' } })],
        [search.name, JSON.stringify({ query: 'tides moon' })],
      ),
      textTurn('Done.'),
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [search],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const [drafted, unfiltered] = results(await collect(agent.run('What drives the tides?')))

    expect(search.effect).toBe('read')
    expect(drafted?.kind).toBe('value')
    expect(drafted?.output).toEqual({ abstain: true, passages: [] })
    expect(unfiltered?.output).toMatchObject({
      abstain: false,
      passages: [{ documentId: 'tides', source: { status: 'published' } }],
    })
  })

  it('FR-R3: given a minSimilarity and hits above and below it, when the retriever runs, then below it the result is { abstain: true, passages: [] }, otherwise passages in descending similarity, at most topK, each with id, documentId, content, similarity and source', async () => {
    const hit = (id: string, similarity: number): VectorHit => ({
      id,
      documentId: id.split('#')[0] ?? id,
      content: `Content of ${id}.`,
      metadata: { status: 'published', title: `Title of ${id}`, owner: 'editorial' },
      similarity,
    })
    const embedder = hashEmbedder({ dimensions: 8 })
    const options = {
      embedder,
      mandatoryFilter: [{ status: 'published' }],
      topK: 3,
      minSimilarity: 0.8,
      sourceKeys: ['title'],
    }

    const below = retriever({
      ...options,
      vectors: filterIgnoringVectors([hit('d#0', 0.5), hit('f#0', 0.79)]),
    })
    expect(await below.retrieve('Anything?')).toEqual({ abstain: true, passages: [] })

    const mixed = retriever({
      ...options,
      vectors: filterIgnoringVectors([
        hit('b#0', 0.9),
        hit('d#0', 0.5),
        hit('a#0', 0.9),
        hit('c#0', 0.95),
        hit('e#0', 0.85),
        hit('f#0', 0.79),
      ]),
    })
    const retrieval = await mixed.retrieve('Anything?')
    expect(retrieval).toEqual({
      abstain: false,
      passages: [
        {
          id: 'c#0',
          documentId: 'c',
          content: 'Content of c#0.',
          similarity: 0.95,
          source: { title: 'Title of c#0' },
        },
        {
          id: 'a#0',
          documentId: 'a',
          content: 'Content of a#0.',
          similarity: 0.9,
          source: { title: 'Title of a#0' },
        },
        {
          id: 'b#0',
          documentId: 'b',
          content: 'Content of b#0.',
          similarity: 0.9,
          source: { title: 'Title of b#0' },
        },
      ],
    })
    for (const passage of retrieval.passages) {
      expect(Object.keys(passage)).toEqual(['id', 'documentId', 'content', 'similarity', 'source'])
    }
  })
})
