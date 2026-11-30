// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A minimal in-memory ApprovalStore, used only as a fixture for approvalStoreContract. The
// reference store, with toJSON and fromJSON, ships in @lugos/hitl (ADR 0004, section 4).
import type { ApprovalRecord, ApprovalStore, StoredRun } from '@lugos/core'

export function fixtureApprovalStore(): ApprovalStore {
  const runs = new Map<string, StoredRun>()
  const records = new Map<string, ApprovalRecord>()
  let versions = 0
  return {
    async saveRun(runId, state) {
      runs.set(runId, { state, version: ++versions, claimed: false })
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
      const record = { ...stored, ...update, version: stored.version + 1 }
      records.set(requestId, record)
      return { kind: 'ok', record }
    },
    async pendingFor({ assignee }) {
      return [...records.values()]
        .filter((r) => r.status === 'pending')
        .filter((r) => assignee === undefined || r.assignees.includes(assignee))
        .sort((a, b) => a.createdAt - b.createdAt)
    },
    async forRun(runId) {
      return [...records.values()].filter((record) => record.runId === runId)
    },
  }
}
