// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: retrieve the passages that answer a question, or abstain when none is relevant enough.
// The guide indexes documents and retrieves from them with `memoryVectorPort`:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#a-complete-program
// Here a vector store adapter returns hits with chosen similarities, to show exactly which
// passages a retrieval keeps and in which order.
import type { EmbeddingPort, VectorHit, VectorPort } from '@lugos/core'
import { LugosConfigError, LugosError } from '@lugos/core'
import {
  type Passage,
  type Retrieval,
  type RetrieveOptions,
  type Retriever,
  type RetrieverOptions,
  retriever,
} from '@lugos/rag'
import { hashEmbedder } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A vector store adapter whose query returns `hits` as they are. */
const storeReturning = (hits: readonly VectorHit[]): VectorPort => ({
  async replaceDocument() {},
  async fingerprint() {
    return undefined
  },
  async deleteDocument() {},
  async query() {
    return hits
  },
})

const hit = (id: string, similarity: number): VectorHit => ({
  id,
  documentId: id.split('#')[0] ?? id,
  content: `Content of ${id}.`,
  metadata: { status: 'published', title: `Title of ${id}`, owner: 'editorial' },
  similarity,
})

describe('retrieve passages', () => {
  it('FR-R3: given a minSimilarity and hits above and below it, when the retriever runs, then below it the result is { abstain: true, passages: [] }, otherwise passages in descending similarity, at most topK, each with id, documentId, content, similarity and source', async () => {
    const options = {
      embedder: hashEmbedder({ dimensions: 8 }),
      mandatoryFilter: [{ status: 'published' }],
      topK: 3,
      minSimilarity: 0.8, // calibrated on questions the corpus cannot answer
      sourceKeys: ['title'], // the metadata the model may see; `owner` stays private
    }

    const below = retriever({
      ...options,
      vectors: storeReturning([hit('d#0', 0.5), hit('f#0', 0.79)]),
    })
    expect(await below.retrieve('Who owns the moon?')).toEqual({ abstain: true, passages: [] })

    const exactly = retriever({ ...options, vectors: storeReturning([hit('g#0', 0.8)]) })
    expect((await exactly.retrieve('Anything?')).passages.map((passage) => passage.id)).toEqual([
      'g#0',
    ])

    const mixed: Retriever = retriever({
      ...options,
      vectors: storeReturning([
        hit('b#0', 0.9),
        hit('d#0', 0.5),
        hit('a#0', 0.9),
        hit('c#0', 0.95),
        hit('e#0', 0.85),
        hit('f#0', 0.79),
      ]),
    })
    const retrieval = await mixed.retrieve('Anything?')
    // Best first, equal similarities by id, at most topK: e#0 (0.85) is the fourth and is left out.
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
    expectTypeOf(retrieval).toEqualTypeOf<Retrieval>()
    expectTypeOf(retrieval.passages).toEqualTypeOf<readonly Passage[]>()
  })

  it('given a topK that is not a positive integer or a minSimilarity that is not finite, when the retriever is created, then LugosConfigError is thrown; given an embedder that returns no embedding, when it retrieves, then it rejects with LugosError embedding_invalid', async () => {
    const base = {
      embedder: hashEmbedder({ dimensions: 8 }),
      vectors: storeReturning([]),
      mandatoryFilter: [{ status: 'published' }],
    }
    for (const topK of [0, -1, 1.5, Number.NaN]) {
      expect(() => retriever({ ...base, topK })).toThrow(LugosConfigError)
    }
    for (const minSimilarity of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => retriever({ ...base, topK: 3, minSimilarity })).toThrow(LugosConfigError)
    }

    const silent: EmbeddingPort = { id: 'silent', embed: async () => ({ embeddings: [] }) }
    const options: RetrieverOptions = { ...base, embedder: silent, topK: 3 }
    const search = retriever(options)
    await expect(search.retrieve('Anything?')).rejects.toThrow(LugosError)
    await expect(search.retrieve('Anything?')).rejects.toMatchObject({ code: 'embedding_invalid' })
  })

  it('given a signal that the application aborts, when the retriever runs, then the embedder receives that signal and the retrieval rejects with its reason', async () => {
    const model = hashEmbedder({ dimensions: 8 })
    // An embedding adapter stops when its signal is aborted, as a fetch does.
    const embedder: EmbeddingPort = {
      id: model.id,
      async embed(request) {
        request.signal.throwIfAborted()
        return model.embed(request)
      },
    }
    const search = retriever({
      embedder,
      vectors: storeReturning([hit('a#0', 0.9)]),
      mandatoryFilter: [{ status: 'published' }],
      topK: 3,
    })
    const request = new AbortController()
    const reason = new Error('the user closed the page')
    request.abort(reason)
    const options: RetrieveOptions = { signal: request.signal }

    await expect(search.retrieve('Anything?', options)).rejects.toBe(reason)
  })

  it('given sourceKeys naming a key some passages lack and an inherited key, and a store that also returns hits outside the mandatory filter, when the retriever runs, then those hits are dropped and each source holds only the listed keys the passage itself has', async () => {
    const search = retriever({
      embedder: hashEmbedder({ dimensions: 8 }),
      vectors: storeReturning([
        { ...hit('a#0', 0.5), metadata: { status: 'published', title: 'A', secret: 's' } },
        { ...hit('b#0', 0.9), metadata: { status: 'draft', title: 'B' } },
        { ...hit('c#0', 0.7), metadata: { title: 'C' } },
        { ...hit('d#0', 0.6), metadata: { status: 'published' } },
      ]),
      mandatoryFilter: [{ status: 'published' }],
      topK: 5,
      sourceKeys: ['title', '__proto__', 'toString'],
    })

    const { passages } = await search.retrieve('Anything?')

    expect(passages.map(({ id, source }) => ({ id, source }))).toEqual([
      { id: 'd#0', source: {} },
      { id: 'a#0', source: { title: 'A' } },
    ])
  })
})
