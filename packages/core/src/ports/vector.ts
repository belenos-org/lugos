// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Filter } from '../domain/filter.ts'
import type { JsonValue } from '../domain/json.ts'

/** One stored chunk of a document, with its embedding. */
export type VectorRecord = {
  readonly id: string
  readonly documentId: string
  readonly content: string
  readonly metadata: { readonly [key: string]: JsonValue }
  readonly vector: readonly number[]
}

/** One query result; `similarity` is higher-is-better. */
export type VectorHit = Omit<VectorRecord, 'vector'> & { readonly similarity: number }

/**
 * A vector store, implemented by an adapter. `replaceDocument` is atomic: the document's old
 * chunks disappear and the new ones appear together. `query` returns only hits whose metadata
 * satisfies every clause of `filter`, as `matchesFilter` defines it.
 */
export interface VectorPort {
  replaceDocument(document: {
    readonly documentId: string
    readonly fingerprint: string
    readonly chunks: readonly VectorRecord[]
  }): Promise<void>
  fingerprint(documentId: string): Promise<string | undefined>
  deleteDocument(documentId: string): Promise<void>
  query(query: {
    readonly vector: readonly number[]
    readonly topK: number
    readonly filter: Filter
  }): Promise<readonly VectorHit[]>
}
