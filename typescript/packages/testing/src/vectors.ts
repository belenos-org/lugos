// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A deterministic embedder and an in-memory VectorPort for offline tests (ADR 0004, sections 3
// and 6).
import { Buffer } from 'node:buffer'
import {
  type EmbeddingPort,
  LugosConfigError,
  matchesFilter,
  type VectorPort,
  type VectorRecord,
} from '@lugos/core'

/** The lower-cased letter and digit runs of `text`, after NFKC normalisation. */
const tokens = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []

/** FNV-1a over the UTF-16 code units of `token`, as an unsigned 32-bit integer. */
function fnv1a(token: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < token.length; index++) {
    hash = Math.imul(hash ^ token.charCodeAt(index), 0x01000193)
  }
  return hash >>> 0
}

/**
 * The Euclidean length as a sum of squares and `Math.sqrt`, both exact IEEE 754 operations:
 * `Math.hypot` leaves its precision to each engine, so its last digit differs between runtimes.
 */
const lengthOf = (vector: readonly number[]) =>
  Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))

function normalise(vector: number[]): number[] {
  const length = lengthOf(vector)
  return length === 0 ? vector : vector.map((value) => value / length)
}

/**
 * An `EmbeddingPort` that hashes each token of a text into one of `dimensions` buckets, with a
 * sign taken from the hash, and L2-normalises the result. Texts sharing tokens get close vectors,
 * whatever their case and punctuation; a text without tokens gets a zero vector. No model, no
 * network: the same text always gives the same vector. `id` defaults to `hash:<dimensions>`.
 */
export function hashEmbedder(options: {
  readonly dimensions: number
  readonly id?: string
}): EmbeddingPort {
  const { dimensions } = options
  if (!Number.isInteger(dimensions) || dimensions < 1) {
    throw new LugosConfigError(
      `hashEmbedder: dimensions must be a positive integer, not ${dimensions}`,
    )
  }
  return {
    id: options.id ?? `hash:${dimensions}`,
    async embed(request) {
      request.signal.throwIfAborted()
      const size = request.dimensions ?? dimensions
      let inputTokens = 0
      const embeddings = request.values.map((value) => {
        const vector = new Array<number>(size).fill(0)
        for (const token of tokens(value)) {
          const hash = fnv1a(token)
          vector[hash % size] = (vector[hash % size] ?? 0) + (hash & 0x80000000 ? -1 : 1)
          inputTokens++
        }
        return normalise(vector)
      })
      return { embeddings, usage: { inputTokens } }
    },
  }
}

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(
      `memoryVectorPort: a vector of ${a.length} dimensions, a query of ${b.length} dimensions`,
    )
  }
  const dot = a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0)
  const lengths = lengthOf(a) * lengthOf(b)
  return lengths === 0 ? 0 : dot / lengths
}

/** Orders well-formed strings by Unicode code point, as UTF-8 bytes compare. */
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))

/**
 * A `VectorPort` that also lists its documents, declared structurally: this package cannot import
 * `@lugos/rag`, whose `ListableVectorPort` is assignable to this type and back. `limit` is an
 * integer from 1 to 1,000, another value is refused with `config_invalid` before any read; the
 * cursor is opaque; the last page has none. Every document present for the whole paging is listed
 * exactly once, one deleted between two pages is not listed, and the order is stable for
 * unchanged documents.
 */
export interface ListableVectorPortShape extends VectorPort {
  listDocuments(query: { readonly limit: number; readonly cursor?: string | undefined }): Promise<{
    readonly items: readonly { readonly documentId: string; readonly fingerprint: string }[]
    readonly cursor?: string
  }>
}

/**
 * A `VectorPort` held in memory. `query` keeps the records whose metadata satisfies the filter,
 * as `matchesFilter` defines it, scores them by cosine similarity (0 against a zero vector), and
 * returns at most `topK`, by similarity descending, equal similarities by `id`. `listDocuments`
 * lists in ascending order of document id by Unicode code point; the cursor is the last id listed.
 */
export function memoryVectorPort(): ListableVectorPortShape {
  const documents = new Map<string, { fingerprint: string; chunks: readonly VectorRecord[] }>()
  return {
    async replaceDocument({ documentId, fingerprint, chunks }) {
      documents.set(documentId, { fingerprint, chunks: [...chunks] })
    },
    async fingerprint(documentId) {
      return documents.get(documentId)?.fingerprint
    },
    async deleteDocument(documentId) {
      documents.delete(documentId)
    },
    async query({ vector, topK, filter }) {
      return [...documents.values()]
        .flatMap((document) => document.chunks)
        .filter((record) => matchesFilter(record.metadata, filter))
        .map(({ vector: stored, ...hit }) => ({ ...hit, similarity: cosine(stored, vector) }))
        .sort((a, b) => b.similarity - a.similarity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, Math.max(0, topK))
    },
    async listDocuments({ limit, cursor }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
        throw new LugosConfigError('memoryVectorPort: `limit` is an integer from 1 to 1,000')
      }
      const after = [...documents]
        .filter(([id]) => cursor === undefined || byCodePoint(id, cursor) > 0)
        .sort(([a], [b]) => byCodePoint(a, b))
      const items = after
        .slice(0, limit)
        .map(([documentId, { fingerprint }]) => ({ documentId, fingerprint }))
      const last = items.at(-1)
      return after.length > limit && last ? { items, cursor: last.documentId } : { items }
    },
  }
}
