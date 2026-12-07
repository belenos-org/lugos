// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Erasure by subject (ADR 0017, sections 3 and 4): every record whose labels match, runs first,
// then approvals, then conversations, so that no decided request can be decided again.
import { LugosConfigError } from '@lugos/core'
import type { ListPage, RecordLabels, Scope } from '../domain/stores.ts'
import type { Lifecycle } from './managed.ts'

/** The managed stores `forget` deletes from; each is optional. */
export type ForgetStores = {
  readonly runs?: Lifecycle
  readonly approvals?: Lifecycle
  readonly conversations?: Lifecycle
}
/** The ids `forget` deleted, per kind. */
export type Forgotten = {
  readonly runs: readonly string[]
  readonly approvals: readonly string[]
  readonly conversations: readonly string[]
}

/**
 * Deletes every record of `stores` whose labels include `labels`, under `scope`: runs first,
 * then approvals, then conversations. Empty `labels` reject with `LugosConfigError`, so that a
 * forgotten argument never erases a tenant. It is not atomic with runs in flight.
 */
export async function forget(
  stores: ForgetStores,
  { labels, scope }: { readonly labels: RecordLabels; readonly scope?: Scope },
): Promise<Forgotten> {
  if (Object.keys(labels).length === 0) {
    throw new LugosConfigError('forget needs record labels: empty labels match every record')
  }
  const sweep = async (store: Lifecycle | undefined) => {
    const deleted: string[] = []
    let page: ListPage | undefined
    while (store !== undefined && (page === undefined || page.cursor !== undefined)) {
      const cursor = page?.cursor
      page = await store.list(
        { limit: 1_000, labels, ...(cursor !== undefined && { cursor }) },
        scope,
      )
      for (const { id } of page.items) {
        if ((await store.delete(id, scope)).kind === 'ok') deleted.push(id)
      }
    }
    return deleted
  }
  const runs = await sweep(stores.runs)
  const approvals = await sweep(stores.approvals)
  return { runs, approvals, conversations: await sweep(stores.conversations) }
}
