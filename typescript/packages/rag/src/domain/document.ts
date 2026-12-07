// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a document's fingerprint covers (ADR 0004, section 3): its normalized text, the chunker
// options and the embedding model id, and also its metadata, so that a metadata change (a
// draft published, a published article withdrawn) reaches the vector port.
import type { JsonValue } from '@lugos/core'
import type { ChunkOptions } from './chunker.ts'

/** A document to index. Its `metadata` is copied to each of its chunks. */
export type SourceDocument = {
  readonly documentId: string
  readonly text: string
  readonly metadata?: { readonly [key: string]: JsonValue }
}

/** NFC, with LF line endings. */
export const normalizeText = (text: string): string => text.normalize('NFC').replace(/\r\n?/g, '\n')

/** A JSON value with object keys sorted, so that equal metadata gives equal text. */
function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => [key, canonical(entry)]),
  )
}

/** The text whose SHA-256 is the fingerprint of `document`, whose text is already normalized. */
export function fingerprintSource(
  document: SourceDocument,
  chunking: ChunkOptions,
  embeddingModel: string,
): string {
  return JSON.stringify([
    'lugos.rag.v1',
    document.text,
    chunking.size,
    chunking.overlap,
    embeddingModel,
    canonical(document.metadata ?? {}),
  ])
}
