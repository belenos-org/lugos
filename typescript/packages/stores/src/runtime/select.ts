// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The names a storage accepts, and one page of `find` over records held as values.
import { LugosConfigError } from '@lugos/core'
import type { FoundRecord, RecordIndex, RecordPageOptions, RecordQuery } from '../ports/storage.ts'

/** Refuses a text that is empty, or that UTF-8 cannot hold: two such ids could become one. */
export function checkName(what: string, text: string): void {
  if (text !== '' && !/\p{Surrogate}/u.test(text)) return
  throw new LugosConfigError(`${what} is ${text === '' ? 'empty' : 'not well-formed Unicode'}`)
}

/** Compares by code points, which is the order of the UTF-8 bytes. */
function byBytes(a: string, b: string): number {
  const [left, right] = [[...a], [...b]]
  for (const [at, char] of left.entries()) {
    const other = right[at]
    if (other === undefined) return 1
    if (char !== other) return (char.codePointAt(0) ?? 0) - (other.codePointAt(0) ?? 0)
  }
  return left.length - right.length
}

type Whole = FoundRecord & { readonly body: string }

/** One page of `records`, all of one kind and one partition; `damaged` is the storage's to add. */
export function pageOf(
  records: readonly Whole[],
  { tenant: _, status, group, labels = {}, updatedBefore, updatedAfter }: RecordQuery,
  scope: string,
  { limit, order = 'created', cursor, bodies = false }: RecordPageOptions,
): { readonly found: readonly FoundRecord[]; readonly cursor?: string } {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
    throw new LugosConfigError('`limit` is an integer from 1 to 1,000')
  }
  const place = ({ key, index }: FoundRecord): readonly [number, string] => [
    order === 'created' ? index.createdAt : index.updatedAt,
    key.id,
  ]
  const compare = (a: readonly [number, string], b: readonly [number, string]) =>
    a[0] - b[0] || byBytes(a[1], b[1])
  const passes = (index: RecordIndex) =>
    (status?.includes(index.status) ?? true) &&
    (group === undefined || index.group === group) &&
    Object.entries(labels).every(([name, value]) => index.labels[name] === value) &&
    (updatedBefore === undefined || index.updatedAt < updatedBefore) &&
    (updatedAfter === undefined || index.updatedAt >= updatedAfter)
  const after = cursor === undefined ? undefined : readCursor(cursor, `${scope} ${order}`)
  const rest = records
    .filter((record) => passes(record.index) && !(after && compare(place(record), after) <= 0))
    .sort((a, b) => compare(place(a), place(b)))
  const page = rest.slice(0, limit)
  const last = page.at(-1)
  return {
    found: page.map(({ body, ...found }) => (bodies ? { ...found, body } : found)),
    ...(last &&
      rest.length > limit && { cursor: JSON.stringify([`${scope} ${order}`, ...place(last)]) }),
  }
}

/** Where a page starts: after the date and the id that the last one ended with. */
function readCursor(cursor: string, scope: string): readonly [number, string] {
  try {
    const [of, at, id]: unknown[] = JSON.parse(cursor)
    if (of === scope && typeof at === 'number' && typeof id === 'string') return [at, id]
  } catch {}
  throw new LugosConfigError('the cursor is not of this query')
}
