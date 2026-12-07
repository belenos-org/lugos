// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: test retrieval offline, with hashEmbedder in place of an embedding model and
// memoryVectorPort in place of a vector database. hashEmbedder captures shared words, not
// meaning: it makes retrieval tests deterministic, not good. The VectorPort contract that
// memoryVectorPort passes is in check-a-vector-port-with-the-contract.test.ts.
import { LugosConfigError, type VectorRecord } from '@lugos/core'
import { hashEmbedder, memoryVectorPort } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const signal = new AbortController().signal
const dot = (a: readonly number[], b: readonly number[]) =>
  a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0)
// A sum of squares and Math.sqrt are exact IEEE 754 operations, the same on every runtime;
// Math.hypot's precision is left to each engine.
const length = (vector: readonly number[]) =>
  Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))

describe('search documents without an embedding model', () => {
  it('given a hashEmbedder and a memoryVectorPort, when published and draft chunks are stored and a filtered query runs, then only the published chunk that shares the query words comes back, without its vector', async () => {
    const embedder = hashEmbedder({ dimensions: 64 })
    const texts = ['Published: how to brew tea', 'Draft: tea tasting notes', 'Published: bikes']
    const { embeddings } = await embedder.embed({ values: texts, signal })

    const port = memoryVectorPort()
    await port.replaceDocument({
      documentId: 'notes',
      fingerprint: 'v1',
      chunks: texts.map((content, index) => ({
        id: `notes#${index}`,
        documentId: 'notes',
        content,
        metadata: { status: content.startsWith('Draft') ? 'draft' : 'published' },
        vector: embeddings[index] ?? [],
      })),
    })
    const [query = []] = (await embedder.embed({ values: ['brew tea'], signal })).embeddings
    const hits = await port.query({ vector: query, topK: 1, filter: [{ status: 'published' }] })

    expect(hits).toEqual([
      {
        id: 'notes#0',
        documentId: 'notes',
        content: 'Published: how to brew tea',
        metadata: { status: 'published' },
        similarity: expect.any(Number),
      },
    ])
    expect(await port.fingerprint('notes')).toBe('v1')
    // topK below 1 returns nothing.
    expect(await port.query({ vector: query, topK: 0, filter: [] })).toEqual([])
  })

  it('given hashEmbedder, when it embeds texts, then each vector has the given size and length 1, is the same on every run, and texts sharing words are close whatever their case and punctuation', async () => {
    const embedder = hashEmbedder({ dimensions: 256 })
    expect(embedder.id).toBe('hash:256')
    const values = [
      'Published articles about cats',
      'published ARTICLES, about cats!',
      'quantum flux',
    ]
    const first = await embedder.embed({ values, signal })
    const again = await hashEmbedder({ dimensions: 256, id: 'hash:other' }).embed({
      values,
      signal,
    })

    expect(first.embeddings).toEqual(again.embeddings)
    for (const vector of first.embeddings) {
      expect(vector).toHaveLength(256)
      expect(length(vector)).toBeCloseTo(1, 10)
    }
    expect(first.usage).toEqual({ inputTokens: 10 })
    const [a = [], b = [], c = []] = first.embeddings
    expect(dot(a, b)).toBeCloseTo(1, 10)
    expect(dot(a, c)).toBeLessThan(0.5)
  })

  it('given hashEmbedder, when a request asks for other dimensions or holds no word, then it honours the dimensions and gives a zero vector, which every stored chunk scores 0 against', async () => {
    const embedder = hashEmbedder({ dimensions: 8 })
    const { embeddings } = await embedder.embed({ values: ['  ?! '], dimensions: 4, signal })
    expect(embeddings).toEqual([[0, 0, 0, 0]])

    const port = memoryVectorPort()
    const chunk: VectorRecord = {
      id: 'a#0',
      documentId: 'a',
      content: 'a',
      metadata: {},
      vector: [1, 0, 0, 0],
    }
    await port.replaceDocument({ documentId: 'a', fingerprint: 'f', chunks: [chunk] })
    expect((await port.query({ vector: embeddings[0] ?? [], topK: 1, filter: [] }))[0]).toEqual({
      id: 'a#0',
      documentId: 'a',
      content: 'a',
      metadata: {},
      similarity: 0,
    })
  })

  it('Regression: 2cffbef (Math.hypot gave other last digits on Bun and Node): given memoryVectorPort, when it scores, then similarity is the cosine computed with plain arithmetic, so Bun and Node give the same digits', async () => {
    // Words weighted 1, 2 or 3 times: the text's vector is the normalised weighted sum of each
    // word's vector, with every length computed as a sum of squares and Math.sqrt.
    const embedder = hashEmbedder({ dimensions: 5 })
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu'.split(' ')
    const text = words.flatMap((word, index) => Array<string>((index % 3) + 1).fill(word)).join(' ')
    const single = await embedder.embed({ values: words, signal })
    const raw = new Array<number>(5).fill(0)
    words.forEach((_, index) => {
      for (const [at, value] of (single.embeddings[index] ?? []).entries()) {
        raw[at] = (raw[at] ?? 0) + value * ((index % 3) + 1)
      }
    })
    const [vector] = (await embedder.embed({ values: [text], signal })).embeddings
    expect(vector).toEqual(raw.map((value) => value / length(raw)))

    // [0, 0, 3, 1, 2] is a vector whose Math.hypot differs from that in the last digit.
    const v = [0, 0, 3, 1, 2]
    const port = memoryVectorPort()
    const chunks = [{ id: 'v', documentId: 'v', content: 'v', metadata: {}, vector: v }]
    await port.replaceDocument({ documentId: 'v', fingerprint: 'f', chunks })
    const [hit] = await port.query({ vector: v, topK: 1, filter: [] })
    expect(hit?.similarity).toBe(14 / (length(v) * length(v)))
  })

  it('given the errors a user meets, when dimensions are not a positive integer, a query vector has another size, or the signal is aborted, then each fails with a clear error', async () => {
    expect(() => hashEmbedder({ dimensions: 0 })).toThrow(LugosConfigError)
    expect(() => hashEmbedder({ dimensions: 1.5 })).toThrow(LugosConfigError)

    const port = memoryVectorPort()
    const chunks = [{ id: 'a#0', documentId: 'a', content: 'a', metadata: {}, vector: [1, 0] }]
    await port.replaceDocument({ documentId: 'a', fingerprint: 'f', chunks })
    await expect(port.query({ vector: [1, 0, 0], topK: 1, filter: [] })).rejects.toThrow(
      /dimensions/,
    )

    const controller = new AbortController()
    controller.abort(new Error('the user left'))
    await expect(
      hashEmbedder({ dimensions: 8 }).embed({ values: ['a'], signal: controller.signal }),
    ).rejects.toThrow('the user left')
  })
})
