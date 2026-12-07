// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Indexing that skips unchanged documents (ADR 0004, section 3): a document whose fingerprint
// is unchanged is neither embedded nor written; a changed one is chunked, embedded whole and
// replaced atomically.
import type { EmbeddingPort, VectorPort } from '@lugos/core'
import { LugosError } from '@lugos/core'
import { type ChunkOptions, checkChunkOptions, chunkMarkdown } from '../domain/chunker.ts'
import { fingerprintSource, normalizeText, type SourceDocument } from '../domain/document.ts'
import { sha256 } from './fingerprint.ts'

/**
 * A `VectorPort` that also lists its documents, so that an application finds every document to
 * erase or re-index (ADR 0020, section 7). `limit` is an integer from 1 to 1,000, another value is
 * refused with `config_invalid` before any read; the cursor is opaque; the last page has none.
 * Every document present for the whole paging is listed exactly once, one deleted between two
 * pages is not listed and does not fail the paging, and the order is stable for unchanged
 * documents. `listableVectorPortContract` of `@lugos/testing/contracts` checks an adapter.
 */
export interface ListableVectorPort extends VectorPort {
  listDocuments(query: { readonly limit: number; readonly cursor?: string | undefined }): Promise<{
    readonly items: readonly { readonly documentId: string; readonly fingerprint: string }[]
    readonly cursor?: string
  }>
}

export type IndexOptions = {
  readonly embedder: EmbeddingPort
  readonly vectors: VectorPort
  readonly chunking: ChunkOptions
  readonly documents: readonly SourceDocument[]
  readonly signal?: AbortSignal
}

/** The ids of the documents that were indexed and of those left unchanged, in input order. */
export type IndexReport = {
  readonly indexed: readonly string[]
  readonly unchanged: readonly string[]
}

/**
 * Indexes `documents` one after another. Each chunk gets the id `${documentId}#${index}` and the
 * document's metadata plus its `headingPath`. Throws `LugosConfigError` for invalid chunk
 * options, and `LugosError` (`embedding_invalid`) when the embedder returns a wrong count.
 */
export async function indexDocuments(options: IndexOptions): Promise<IndexReport> {
  const { embedder, vectors, chunking } = options
  checkChunkOptions(chunking)
  const signal = options.signal ?? new AbortController().signal
  const indexed: string[] = []
  const unchanged: string[] = []
  for (const source of options.documents) {
    const document = { ...source, text: normalizeText(source.text) }
    const { documentId } = document
    const fingerprint = await sha256(fingerprintSource(document, chunking, embedder.id))
    if ((await vectors.fingerprint(documentId)) === fingerprint) {
      unchanged.push(documentId)
      continue
    }
    const chunks = chunkMarkdown(document.text, chunking)
    const values = chunks.map((chunk) => chunk.content)
    const { embeddings } =
      values.length === 0 ? { embeddings: [] } : await embedder.embed({ values, signal })
    if (embeddings.length !== chunks.length) {
      throw new LugosError(
        'embedding_invalid',
        `${embedder.id} returned ${embeddings.length} embeddings for ${chunks.length} chunks of ${documentId}`,
      )
    }
    await vectors.replaceDocument({
      documentId,
      fingerprint,
      chunks: chunks.map((chunk, index) => ({
        id: `${documentId}#${index}`,
        documentId,
        content: chunk.content,
        metadata: { ...document.metadata, headingPath: [...chunk.headingPath] },
        vector: embeddings[index] ?? [],
      })),
    })
    indexed.push(documentId)
  }
  return { indexed, unchanged }
}
