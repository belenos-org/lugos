// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/rag. Only what this file exports is public.
export type { Chunk, ChunkOptions } from './domain/chunker.ts'
export { chunkMarkdown } from './domain/chunker.ts'
export type { SourceDocument } from './domain/document.ts'
export type { Passage, Retrieval } from './domain/filter.ts'
export type { GroundedCitationsOptions } from './runtime/grounding.ts'
export { groundedCitations } from './runtime/grounding.ts'
export type { IndexOptions, IndexReport, ListableVectorPort } from './runtime/indexing.ts'
export { indexDocuments } from './runtime/indexing.ts'
export type {
  MandatoryFilter,
  RetrievalInput,
  RetrieveOptions,
  Retriever,
  RetrieverOptions,
} from './runtime/retriever.ts'
export { retrievalTool, retriever } from './runtime/retriever.ts'
