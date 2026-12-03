// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference in-memory RunStore (ADR 0008, section 1), managed when given a clock (ADR 0017,
// section 5). Durable stores are the caller's adapters.
import type { Clock, RunStore, SerializedRunState } from '@lugos/core'
import { checkPrune, type ManagedRunStoreShape, page, type RunRecordOf, table } from './managed.ts'

/**
 * Returns an empty in-memory `RunStore`, for tests and single-process applications. Each method
 * reads, decides and writes without awaiting, so concurrent writes never lose one another.
 * Given a `clock`, it is a managed store: each method takes an optional last scope whose tenant
 * is a partition of its own, every write stamps the record's `updatedAt` with `clock`, and
 * `delete`, `prune` and `list` act on records. `State` types the state slot.
 */
export function memoryRunStore(): RunStore
export function memoryRunStore<State = SerializedRunState>(options: {
  readonly clock: Clock
}): ManagedRunStoreShape<State>
export function memoryRunStore<State>(options?: {
  readonly clock: Clock
}): ManagedRunStoreShape<State> | RunStore {
  if (options === undefined) {
    const { create, load, acquire, write } = memoryRunStore({ clock: { now: () => 0 } })
    return { create, load, acquire, write }
  }
  const records = table<RunRecordOf<State>>(options.clock)
  const summaries = (scope: Parameters<typeof records.rows>[0]) =>
    records.rows(scope).map(({ id, updatedAt, labels, value }) => {
      return { id, updatedAt, labels, status: value.status }
    })
  return {
    kind: 'run',
    async create(record, scope) {
      if (records.get(record.runId, scope) !== undefined) return { kind: 'conflict' }
      records.set(record.runId, record, scope)
      return { kind: 'ok' }
    },
    async load(runId, scope) {
      return records.get(runId, scope)
    },
    async acquire(runId, version, lease, now, scope) {
      const record = records.get(runId, scope)
      if (record === undefined) return { kind: 'missing' }
      const held = record.lease !== undefined && now < record.lease.expiresAt
      if (record.version !== version || record.status === 'ended' || held) {
        return { kind: 'conflict', record }
      }
      const acquired = { ...record, version: version + 1, lease, status: 'running' } as const
      records.set(runId, acquired, scope)
      return { kind: 'ok', record: acquired }
    },
    async write(runId, { owner, version }, { entry, expiresAt, ...fields }, scope) {
      const record = records.get(runId, scope)
      if (record?.status === 'ended' || record?.lease?.owner !== owner) return { kind: 'lost' }
      if (record.version !== version) return { kind: 'lost' }
      const { lease: _released, ...kept } = record
      const journal =
        entry === undefined
          ? record.journal
          : [...record.journal.filter(({ key }) => key !== entry.key), entry]
      const update = { ...kept, ...fields, journal }
      records.set(
        runId,
        expiresAt === null ? update : { ...update, lease: { owner, expiresAt } },
        scope,
      )
      return { kind: 'ok' }
    },
    async delete(runId, scope) {
      return { kind: records.delete(runId, scope) ? 'ok' : 'missing' }
    },
    async prune(query, scope) {
      checkPrune(query)
      const { before, limit, status = ['ended'] } = query
      const deleted = summaries(scope)
        .filter((item) => item.updatedAt < before && item.status !== 'running')
        .filter((item) => status.some((kept) => kept === item.status))
        .slice(0, limit)
        .map((item) => item.id)
      for (const id of deleted) records.delete(id, scope)
      return { deleted }
    },
    async list(query, scope) {
      return page(summaries(scope), query)
    },
  }
}
