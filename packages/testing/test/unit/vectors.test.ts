// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Unit tests of seededRandom, hashEmbedder and memoryVectorPort.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { hashEmbedder, memoryVectorPort, seededRandom } from '../../src/index.ts'

const signal = new AbortController().signal
const norm = (vector: readonly number[]) => Math.hypot(...vector)
const dot = (a: readonly number[], b: readonly number[]) =>
  a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0)

describe('seededRandom', () => {
  it('gives the same sequence for the same seed, and another for another seed', () => {
    const draw = (seed: number) => {
      const random = seededRandom(seed)
      return [random.next(), random.int(1, 6), random.pick(['a', 'b', 'c'])]
    }
    expect(draw(42)).toEqual(draw(42))
    expect(draw(42)).not.toEqual(draw(43))
  })

  it('keeps next in [0, 1), int within its bounds and pick within the array', () => {
    const random = seededRandom(7)
    for (let index = 0; index < 500; index++) {
      const value = random.next()
      expect(value >= 0 && value < 1).toBe(true)
      const int = random.int(-2, 3)
      expect(Number.isInteger(int) && int >= -2 && int <= 3).toBe(true)
      expect(['x', 'y']).toContain(random.pick(['x', 'y']))
    }
    const seen = new Set(Array.from({ length: 200 }, () => random.int(1, 3)))
    expect([...seen].sort()).toEqual([1, 2, 3])
  })

  it('throws when picking from an empty array', () => {
    expect(() => seededRandom(1).pick([])).toThrow(/empty/)
  })
})

describe('hashEmbedder', () => {
  it('computes lengths with plain arithmetic, so every runtime gives the same digits', async () => {
    // Math.hypot's precision is left to each engine; a sum of squares and Math.sqrt are exact
    // IEEE 754 operations, identical on Bun and Node. [0, 0, 3, 1, 2] is a vector whose
    // Math.hypot differs from that in the last digit.
    const plainLength = (vector: readonly number[]) =>
      Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
    const embedder = hashEmbedder({ dimensions: 5 })
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu'.split(' ')
    const text = words.flatMap((word, index) => Array<string>((index % 3) + 1).fill(word)).join(' ')
    const single = await embedder.embed({ values: words, signal })
    const raw = new Array<number>(5).fill(0)
    words.forEach((_, index) => {
      const unit = single.embeddings[index] ?? []
      unit.forEach((value, at) => {
        raw[at] = (raw[at] ?? 0) + value * ((index % 3) + 1)
      })
    })
    const [vector] = (await embedder.embed({ values: [text], signal })).embeddings
    expect(vector).toEqual(raw.map((value) => value / plainLength(raw)))

    const v = [0, 0, 3, 1, 2]
    const port = memoryVectorPort()
    const chunks = [{ id: 'v', documentId: 'v', content: 'v', metadata: {}, vector: v }]
    await port.replaceDocument({ documentId: 'v', fingerprint: 'f', chunks })
    const [hit] = await port.query({ vector: v, topK: 1, filter: [] })
    expect(hit?.similarity).toBe(14 / (plainLength(v) * plainLength(v)))
  })

  it('embeds each value deterministically into an L2-normalised vector of the given size, in input order', async () => {
    const embedder = hashEmbedder({ dimensions: 64 })
    expect(embedder.id).toBe('hash:64')
    const values = ['Draft articles stay private.', 'The cat sat on the mat']
    const first = await embedder.embed({ values, signal })
    const again = await hashEmbedder({ dimensions: 64, id: 'hash:other' }).embed({ values, signal })
    expect(first.embeddings).toEqual(again.embeddings)
    expect(first.embeddings).toHaveLength(2)
    for (const vector of first.embeddings) {
      expect(vector).toHaveLength(64)
      expect(norm(vector)).toBeCloseTo(1, 10)
    }
    expect(first.usage).toEqual({ inputTokens: 10 })
  })

  it('makes texts sharing tokens closer than unrelated texts, whatever their case and punctuation', async () => {
    const embedder = hashEmbedder({ dimensions: 256 })
    const { embeddings } = await embedder.embed({
      values: ['Published articles about cats', 'published ARTICLES, about cats!', 'quantum flux'],
      signal,
    })
    const [a, b, c] = embeddings
    expect(dot(a ?? [], b ?? [])).toBeCloseTo(1, 10)
    expect(dot(a ?? [], c ?? [])).toBeLessThan(0.5)
  })

  it('gives a zero vector for a text without tokens, honours the requested dimensions, and rejects on an aborted signal', async () => {
    const embedder = hashEmbedder({ dimensions: 8 })
    const { embeddings } = await embedder.embed({ values: ['  ?! '], dimensions: 4, signal })
    expect(embeddings).toEqual([[0, 0, 0, 0]])
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(embedder.embed({ values: ['a'], signal: controller.signal })).rejects.toThrow(
      'stop',
    )
  })

  it('throws LugosConfigError for dimensions that are not a positive integer', () => {
    expect(() => hashEmbedder({ dimensions: 0 })).toThrow(LugosConfigError)
    expect(() => hashEmbedder({ dimensions: 1.5 })).toThrow(LugosConfigError)
  })
})

describe('memoryVectorPort', () => {
  const chunk = (id: string, vector: number[], metadata = {}) => ({
    id,
    documentId: id.split('#')[0] ?? id,
    content: `content of ${id}`,
    metadata,
    vector,
  })

  it('scores by cosine similarity, without returning the vectors', async () => {
    const port = memoryVectorPort()
    await port.replaceDocument({
      documentId: 'a',
      fingerprint: 'f',
      chunks: [chunk('a#0', [3, 4])],
    })
    const hits = await port.query({ vector: [6, 8], topK: 1, filter: [] })
    expect(hits).toEqual([
      { id: 'a#0', documentId: 'a', content: 'content of a#0', metadata: {}, similarity: 1 },
    ])
  })

  it('gives a zero vector a similarity of 0, and rejects a vector of another size', async () => {
    const port = memoryVectorPort()
    await port.replaceDocument({
      documentId: 'a',
      fingerprint: 'f',
      chunks: [chunk('a#0', [0, 0])],
    })
    expect((await port.query({ vector: [1, 0], topK: 1, filter: [] }))[0]?.similarity).toBe(0)
    await expect(port.query({ vector: [1, 0, 0], topK: 1, filter: [] })).rejects.toThrow(
      /dimensions/,
    )
  })

  it('returns nothing for a topK below 1', async () => {
    const port = memoryVectorPort()
    await port.replaceDocument({ documentId: 'a', fingerprint: 'f', chunks: [chunk('a#0', [1])] })
    expect(await port.query({ vector: [1], topK: 0, filter: [] })).toEqual([])
  })
})
