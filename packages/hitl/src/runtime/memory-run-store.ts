// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference in-memory RunStore (ADR 0008, section 1). Durable stores are the caller's adapters.
import type { RunRecord, RunStore } from '@lugos/core'

/**
 * Returns an empty in-memory `RunStore`, for tests and single-process applications. Each method
 * reads, decides and writes without awaiting, so concurrent writes never lose one another.
 */
export function memoryRunStore(): RunStore {
  const records = new Map<string, RunRecord>()
  return {
    async create(record) {
      if (records.has(record.runId)) return { kind: 'conflict' }
      records.set(record.runId, record)
      return { kind: 'ok' }
    },
    async load(runId) {
      return records.get(runId)
    },
    async acquire(runId, version, lease, now) {
      const record = records.get(runId)
      if (record === undefined) return { kind: 'missing' }
      const held = record.lease !== undefined && now < record.lease.expiresAt
      if (record.version !== version || record.status === 'ended' || held) {
        return { kind: 'conflict', record }
      }
      const acquired: RunRecord = { ...record, version: version + 1, lease, status: 'running' }
      records.set(runId, acquired)
      return { kind: 'ok', record: acquired }
    },
    async write(runId, { owner, version }, { entry, expiresAt, ...fields }) {
      const record = records.get(runId)
      if (record?.status === 'ended' || record?.lease?.owner !== owner) return { kind: 'lost' }
      if (record.version !== version) return { kind: 'lost' }
      const { lease: _released, ...kept } = record
      const journal =
        entry === undefined
          ? record.journal
          : [...record.journal.filter(({ key }) => key !== entry.key), entry]
      records.set(runId, {
        ...kept,
        ...fields,
        journal,
        ...(expiresAt !== null && { lease: { owner, expiresAt } }),
      })
      return { kind: 'ok' }
    },
  }
}
