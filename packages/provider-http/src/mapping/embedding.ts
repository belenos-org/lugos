// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// An EmbeddingRequest as an embeddings request body, and the response back in input order.
import type { EmbeddingRequest, EmbeddingResponse } from '@lugos/core'
import { isRecord, ProviderError } from './errors.ts'
import type { JsonObject } from './request.ts'

/** The embeddings body for `modelId`: the values in order, as floats; `dimensions` when set. */
export function embeddingBody(
  modelId: string,
  request: Pick<EmbeddingRequest, 'values' | 'dimensions'>,
): JsonObject {
  return {
    model: modelId,
    input: [...request.values],
    ...(request.dimensions === undefined ? {} : { dimensions: request.dimensions }),
    encoding_format: 'float',
  }
}

const isVector = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'number')

/**
 * The embeddings of a 2xx response body, placed by their `index` (by list order when it is
 * missing), with `prompt_tokens` as `inputTokens`. A ProviderError unless there is exactly one
 * vector of numbers for each of the `count` values.
 */
export function embeddingResponseOf(
  status: number,
  value: unknown,
  count: number,
): EmbeddingResponse | ProviderError {
  const invalid = (reason: string) =>
    new ProviderError({ status, message: `Invalid embeddings response: ${reason}` })
  const data: readonly unknown[] = isRecord(value) && Array.isArray(value.data) ? value.data : []
  if (data.length !== count) return invalid(`${data.length} embeddings for ${count} values`)
  const embeddings: (readonly number[] | undefined)[] = Array.from(
    { length: count },
    () => undefined,
  )
  for (const [position, item] of data.entries()) {
    if (!isRecord(item) || !isVector(item.embedding)) return invalid('an embedding is not numbers')
    const index = typeof item.index === 'number' ? item.index : position
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      embeddings[index] !== undefined
    ) {
      return invalid(`index ${index} is out of range or repeated`)
    }
    embeddings[index] = item.embedding
  }
  const vectors = embeddings.filter((vector) => vector !== undefined)
  const usage = isRecord(value) && isRecord(value.usage) ? value.usage.prompt_tokens : undefined
  return typeof usage === 'number'
    ? { embeddings: vectors, usage: { inputTokens: usage } }
    : { embeddings: vectors }
}
