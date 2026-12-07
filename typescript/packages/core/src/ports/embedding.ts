// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

export type EmbeddingRequest = {
  readonly values: readonly string[]
  readonly dimensions?: number
  readonly signal: AbortSignal
}

/** One embedding per value, in input order. */
export type EmbeddingResponse = {
  readonly embeddings: readonly (readonly number[])[]
  readonly usage?: { readonly inputTokens?: number }
}

/** An embedding model, implemented by an adapter. */
export interface EmbeddingPort {
  readonly id: string
  embed(request: EmbeddingRequest): Promise<EmbeddingResponse>
}
