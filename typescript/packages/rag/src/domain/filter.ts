// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Retrieval that cannot leave its boundaries (ADR 0004, section 3): the mandatory filter is
// checked when it is set, concatenated with other clauses, never merged, and checked again on
// every hit, so that an adapter that ignores filters still cannot leak a passage.
import type { Filter, JsonValue, VectorHit } from '@lugos/core'
import { LugosConfigError, matchesFilter } from '@lugos/core'

/** A retrieved passage: the citation shape that scorers read from `tool.result` events. */
export type Passage = {
  readonly id: string
  readonly documentId: string
  readonly content: string
  readonly similarity: number
  /** The metadata the caller chose to expose, through the retriever's `sourceKeys`. */
  readonly source: { readonly [key: string]: JsonValue }
}

/** The result of retrieval: it abstains exactly when no passage remains. */
export type Retrieval = { readonly abstain: boolean; readonly passages: readonly Passage[] }

/**
 * Returns a frozen copy of a mandatory filter and of each clause, so a later change by the caller
 * cannot empty it; throws `LugosConfigError` when it or a clause is empty.
 */
export function checkMandatory(filter: Filter): Filter {
  if (filter.length === 0 || filter.some((clause) => Object.keys(clause).length === 0)) {
    throw new LugosConfigError(
      'a mandatory filter needs at least one clause, and each clause at least one key',
    )
  }
  return filter.map((clause) => Object.freeze({ ...clause }))
}

/** The mandatory clauses followed by the others: a key of `extra` never replaces a mandatory one. */
export const combine = (mandatory: Filter, extra: Filter): Filter => [...mandatory, ...extra]

const byRank = (a: VectorHit, b: VectorHit) =>
  b.similarity - a.similarity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * The passages among `hits`: those whose metadata satisfies `filter`, by similarity descending
 * and equal similarities by `id`, at most `topK`, then those at or above `minSimilarity`.
 */
export function select(
  hits: readonly VectorHit[],
  filter: Filter,
  options: {
    readonly topK: number
    readonly minSimilarity: number | undefined
    readonly sourceKeys: readonly string[]
  },
): Retrieval {
  const { topK, minSimilarity, sourceKeys } = options
  const passages = hits
    .filter((hit) => matchesFilter(hit.metadata, filter))
    .toSorted(byRank)
    .slice(0, topK)
    .filter((hit) => minSimilarity === undefined || hit.similarity >= minSimilarity)
    .map(({ id, documentId, content, similarity, metadata }) => ({
      id,
      documentId,
      content,
      similarity,
      source: Object.fromEntries(
        sourceKeys.flatMap((key) => {
          const value = metadata[key]
          return Object.hasOwn(metadata, key) && value !== undefined ? [[key, value] as const] : []
        }),
      ),
    }))
  return { abstain: passages.length === 0, passages }
}
