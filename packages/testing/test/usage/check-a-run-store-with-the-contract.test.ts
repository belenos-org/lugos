// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check the durable run store your application writes with runStoreContract
// (docs/guides/testing.md, "The steps", step 5) before a durable run saves through it.
// `makeStore()` returns a fresh, empty store. Every loaded record must equal itself after a JSON
// round trip; journal order is free. The memory store ships with @lugos/hitl; here an
// application's own store, written in the test, passes, and stores that break one rule each fail
// the case that names it. FR-RS1 (test/acceptance/run-store-contract.test.ts) runs eleven such
// broken stores.
import type { RunRecord, RunStore } from '@lugos/core'
import { type ContractCase, runStoreContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

/** An application's run store over a map; it copies what it stores and what it returns. */
function mapRunStore(): RunStore {
  const records = new Map<string, RunRecord>()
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
      // A lease is free when it expired: expiresAt <= now.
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
      // Fencing: only the current owner, at the current version, of a run not ended, writes.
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

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

describe('given an application run store, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of runStoreContract(mapRunStore)) it(name, run)
})

describe('check a run store with the contract', () => {
  it('given a store that treats a lease as live until strictly after expiresAt, when the contract runs, then the acquire case fails: a lease whose expiresAt equals now is expired', async () => {
    const strict = (): RunStore => {
      const inner = mapRunStore()
      return {
        ...inner,
        acquire: (runId, version, lease, now) => inner.acquire(runId, version, lease, now - 1),
      }
    }
    expect(await failing(runStoreContract(strict))).toContainEqual(
      expect.stringMatching(/^acquire: with the current version and a free or expired lease/),
    )
  })

  it('given a store that lets a write through whatever its lease, when another owner took the run over, then the stale write is applied and the fencing case fails', async () => {
    const unfenced = (): RunStore => {
      const inner = mapRunStore()
      return {
        ...inner,
        async write(runId, _lease, update) {
          // The bug: it writes under the stored lease instead of checking the caller's.
          const stored = await inner.load(runId)
          const current = { owner: stored?.lease?.owner ?? '', version: stored?.version ?? 0 }
          return inner.write(runId, current, update)
        },
      }
    }
    expect(await failing(runStoreContract(unfenced))).toContainEqual(
      expect.stringMatching(/^write: fencing: after a takeover/),
    )
  })
})
