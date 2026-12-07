// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

/** Equality conditions on metadata keys: every key of the clause must hold. */
export type FilterClause = { readonly [key: string]: string | number | boolean | null }

/** A list of clauses that must all hold. */
export type Filter = readonly FilterClause[]

/**
 * The one filter predicate: each clause holds when, for each of its own keys, the metadata has
 * that own key with a strictly equal value. A missing key never matches, not even `null`.
 */
export function matchesFilter(
  metadata: { readonly [key: string]: unknown },
  filter: Filter,
): boolean {
  return filter.every((clause) =>
    Object.keys(clause).every(
      (key) => Object.hasOwn(metadata, key) && metadata[key] === clause[key],
    ),
  )
}
