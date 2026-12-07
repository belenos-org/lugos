// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A reference RunStore written for the tests of runStoreContract, and planted stores that each
// break one rule of the port (ADR 0008, section 1).
import type { JournalEntry, RunRecord, RunStore } from '@lugos/core'

/** A RunStore held in `records`, following every rule of the port; it copies what it returns. */
export function referenceRunStore(records = new Map<string, RunRecord>()): RunStore {
  const copy = (record: RunRecord) => structuredClone(record)
  return {
    async create(record) {
      if (records.has(record.runId)) return { kind: 'conflict' }
      records.set(record.runId, copy(record))
      return { kind: 'ok' }
    },
    async load(runId) {
      const record = records.get(runId)
      return record === undefined ? undefined : copy(record)
    },
    async acquire(runId, version, lease, now) {
      const record = records.get(runId)
      if (record === undefined) return { kind: 'missing' }
      const free = record.lease === undefined || record.lease.expiresAt <= now
      if (record.version !== version || record.status === 'ended' || !free) {
        return { kind: 'conflict', record: copy(record) }
      }
      const acquired: RunRecord = { ...record, version: version + 1, lease, status: 'running' }
      records.set(runId, copy(acquired))
      return { kind: 'ok', record: copy(acquired) }
    },
    async write(runId, { owner, version }, { entry, expiresAt, ...fields }) {
      const record = records.get(runId)
      if (record?.lease?.owner !== owner || record.version !== version) return { kind: 'lost' }
      if (record.status === 'ended') return { kind: 'lost' }
      const { lease: _, ...kept } = record
      const journal =
        entry === undefined
          ? record.journal
          : [...record.journal.filter((held) => held.key !== entry.key), entry]
      const lease = expiresAt === null ? {} : { lease: { owner, expiresAt } }
      records.set(runId, copy({ ...kept, ...fields, journal, ...lease }))
      return { kind: 'ok' }
    },
  }
}

/** A reference store and its table, edited by `plant` into a store that breaks one rule. */
const planted =
  (plant: (inner: RunStore, records: Map<string, RunRecord>) => Partial<RunStore>) =>
  (): RunStore => {
    const records = new Map<string, RunRecord>()
    const inner = referenceRunStore(records)
    return { ...inner, ...plant(inner, records) }
  }

/** A store that writes each journal entry without `field`. */
const dropping = (field: 'outcome' | 'attempt') =>
  planted((inner) => ({
    write(runId, lease, { entry, ...update }) {
      if (entry === undefined) return inner.write(runId, lease, update)
      const { [field]: _, ...kept }: JournalEntry = entry
      return inner.write(runId, lease, { ...update, entry: kept })
    },
  }))

/** Planted stores by the rule they break, as FR-RS1 lists them. */
export const plantedRunStores = {
  createOverwrites: planted((_inner, records) => ({
    async create(record) {
      records.set(record.runId, structuredClone(record))
      return { kind: 'ok' }
    },
  })),
  acquireIgnoresLiveLease: planted((inner) => ({
    acquire: (runId, version, lease) => inner.acquire(runId, version, lease, Infinity),
  })),
  acquireIgnoresStaleVersion: planted((inner, records) => ({
    acquire: (runId, _version, lease, now) =>
      inner.acquire(runId, records.get(runId)?.version ?? 0, lease, now),
  })),
  acquireEnded: planted((inner, records) => ({
    acquire(runId, version, lease, now) {
      const record = records.get(runId)
      if (record?.status === 'ended') records.set(runId, { ...record, status: 'interrupted' })
      return inner.acquire(runId, version, lease, now)
    },
  })),
  acquireKeepsVersion: planted((inner, records) => ({
    async acquire(runId, version, lease, now) {
      const result = await inner.acquire(runId, version, lease, now)
      if (result.kind !== 'ok') return result
      const record = { ...result.record, version }
      records.set(runId, record)
      return { kind: 'ok', record }
    },
  })),
  writeIgnoresFencing: planted((inner, records) => ({
    write(runId, lease, update) {
      const record = records.get(runId)
      const current = { owner: record?.lease?.owner ?? lease.owner, version: record?.version ?? 0 }
      return inner.write(runId, current, update)
    },
  })),
  writeChangesEnded: planted((inner, records) => ({
    write(runId, lease, update) {
      const record = records.get(runId)
      if (record?.status === 'ended') records.set(runId, { ...record, status: 'running' })
      return inner.write(runId, lease, update)
    },
  })),
  appendsEntries: planted((inner, records) => ({
    async write(runId, lease, { entry, ...update }) {
      const result = await inner.write(runId, lease, update)
      const record = records.get(runId)
      if (result.kind === 'ok' && entry !== undefined && record !== undefined) {
        records.set(runId, { ...record, journal: [...record.journal, entry] })
      }
      return result
    },
  })),
  dropsOutcome: dropping('outcome'),
  dropsAttempt: dropping('attempt'),
  readsModifiesWrites: planted((inner, records) => ({
    async write(runId, lease, update) {
      const read = records.get(runId)
      await Promise.resolve()
      if (read !== undefined) records.set(runId, read)
      return inner.write(runId, lease, update)
    },
  })),
}
