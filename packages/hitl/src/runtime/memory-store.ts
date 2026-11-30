// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference in-memory ApprovalStore (ADR 0004, section 4). `toJSON` and `fromJSON` let a
// test simulate a restart; durable stores are the caller's adapters.
import type { ApprovalRecord, ApprovalStore, StoredRun } from '@lugos/core'

/** The JSON form of a memory store, as `toJSON` returns it and `fromJSON` reads it. */
export type MemoryApprovalStoreJSON = {
  readonly runs: readonly (StoredRun & { readonly runId: string })[]
  readonly records: readonly ApprovalRecord[]
}

/** An in-memory `ApprovalStore` that serializes to JSON. */
export type MemoryApprovalStore = ApprovalStore & { toJSON(): MemoryApprovalStoreJSON }

function create(json: MemoryApprovalStoreJSON): MemoryApprovalStore {
  const runs = new Map(json.runs.map(({ runId, ...run }): [string, StoredRun] => [runId, run]))
  const records = new Map(json.records.map((record) => [record.requestId, record]))
  return {
    async saveRun(runId, state) {
      runs.set(runId, { state, version: (runs.get(runId)?.version ?? 0) + 1, claimed: false })
    },
    async loadRun(runId) {
      return runs.get(runId)
    },
    async claimRun(runId, version) {
      const run = runs.get(runId)
      if (run === undefined) return { kind: 'missing' }
      if (run.claimed || run.version !== version) return { kind: 'conflict', run }
      const claimed = { ...run, claimed: true }
      runs.set(runId, claimed)
      return { kind: 'ok', run: claimed }
    },
    async put(record) {
      const stored = records.get(record.requestId)
      if (stored !== undefined) return { kind: 'conflict', record: stored }
      records.set(record.requestId, record)
      return { kind: 'ok', record }
    },
    async get(requestId) {
      return records.get(requestId)
    },
    async answer(requestId, version, update) {
      const stored = records.get(requestId)
      if (stored === undefined) return { kind: 'missing' }
      if (stored.version !== version) return { kind: 'conflict', record: stored }
      const record = { ...stored, ...update, version: version + 1 }
      records.set(requestId, record)
      return { kind: 'ok', record }
    },
    async pendingFor({ assignee }) {
      return [...records.values()]
        .filter((record) => record.status === 'pending')
        .filter((record) => assignee === undefined || record.assignees.includes(assignee))
        .sort((a, b) => a.createdAt - b.createdAt)
    },
    async forRun(runId) {
      return [...records.values()].filter((record) => record.runId === runId)
    },
    toJSON: () => ({
      runs: [...runs].map(([runId, run]) => ({ runId, ...run })),
      records: [...records.values()],
    }),
  }
}

/**
 * Returns an empty in-memory `ApprovalStore`. `memoryApprovalStore.fromJSON(json)` returns one
 * holding what a store's `toJSON()` returned, for example after a `JSON.stringify` round trip.
 */
export const memoryApprovalStore: (() => MemoryApprovalStore) & {
  fromJSON(json: MemoryApprovalStoreJSON): MemoryApprovalStore
} = Object.assign(() => create({ runs: [], records: [] }), { fromJSON: create })
