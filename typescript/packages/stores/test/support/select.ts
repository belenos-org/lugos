// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `find` and `purgeMarks` over records held as values, for the two test storages.
import type {
  RecordIndex,
  RecordKey,
  RecordPage,
  RecordPageOptions,
  RecordQuery,
} from '../../src/index.ts'

/** A record as a test storage keeps it; a mark has `deletedAt`, and neither index nor body. */
export type Kept =
  | {
      readonly key: RecordKey
      readonly revision: number
      readonly index: RecordIndex
      readonly body: string
    }
  | { readonly key: RecordKey; readonly revision: number; readonly deletedAt: number }

export const nameOf = ({ kind, tenant, id }: RecordKey) =>
  JSON.stringify([kind, tenant ?? null, id])

/** One page of `kept`, or a rejection for a cursor of another query. */
export function select(
  kept: readonly Kept[],
  kind: string,
  query: RecordQuery,
  { limit, order = 'created', cursor, bodies = false }: RecordPageOptions,
): RecordPage {
  const { tenant, status, group, labels = {}, updatedBefore, updatedAfter } = query
  const date = (index: RecordIndex) => (order === 'created' ? index.createdAt : index.updatedAt)
  const scope = JSON.stringify([kind, query, order])
  const records = kept
    .flatMap((record) => ('index' in record ? [record] : []))
    .filter(({ key }) => key.kind === kind && key.tenant === tenant)
    .filter(
      ({ index }) =>
        (status === undefined || status.includes(index.status)) &&
        (group === undefined || index.group === group) &&
        Object.entries(labels).every(([name, value]) => index.labels[name] === value) &&
        (updatedBefore === undefined || index.updatedAt < updatedBefore) &&
        (updatedAfter === undefined || index.updatedAt >= updatedAfter),
    )
    .sort(
      (a, b) =>
        date(a.index) - date(b.index) ||
        Buffer.compare(Buffer.from(a.key.id), Buffer.from(b.key.id)),
    )
  let start = 0
  if (cursor !== undefined) {
    const [of, at, id]: unknown[] = JSON.parse(cursor)
    if (of !== scope || typeof at !== 'number' || typeof id !== 'string') throw new Error('cursor')
    const next = records.findIndex(
      ({ key, index }) =>
        date(index) > at ||
        (date(index) === at && Buffer.compare(Buffer.from(key.id), Buffer.from(id)) > 0),
    )
    start = next === -1 ? records.length : next
  }
  const page = records.slice(start, start + limit)
  const last = page.at(-1)
  return {
    found: page.map(({ key, revision, index, body }) => ({
      key,
      revision,
      index,
      ...(bodies && { body }),
    })),
    damaged: [],
    ...(last &&
      records.length > start + limit && {
        cursor: JSON.stringify([scope, date(last.index), last.key.id]),
      }),
  }
}
