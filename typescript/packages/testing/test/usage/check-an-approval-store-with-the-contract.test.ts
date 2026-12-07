// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check the approval store your application writes with approvalStoreContract
// (docs/guides/testing.md, "The steps", step 5). `makeStore()` returns a fresh, empty store.
// The reference in-memory store ships with @lugos/hitl and runs this contract there (FR-H7);
// here an application's own store, written in the test, passes it, and stores that break one
// rule each fail the case that names it: compare-and-set (FR-H7), the request's `effect` and
// `requestReason` (FR-H8), `elicitation`, `content` and `action` (FR-ASK4), `outcomeUnknown`
// (FR-DU3).
import type { ApprovalRecord, ApprovalStore, StoredRun } from '@lugos/core'
import { approvalStoreContract, type ContractCase } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

/** An application's approval store, held in two maps. */
function mapApprovalStore(): ApprovalStore {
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

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

/** The store, with `edit` applied over it: a store that breaks one rule. */
const broken = (edit: (inner: ApprovalStore) => Partial<ApprovalStore>) => (): ApprovalStore => {
  const inner = mapApprovalStore()
  return { ...inner, ...edit(inner) }
}

/** A record without `field`. */
const without =
  (field: 'effect' | 'requestReason' | 'elicitation' | 'content' | 'action' | 'outcomeUnknown') =>
  (record: ApprovalRecord): ApprovalRecord => {
    const { [field]: _, ...kept } = record
    return kept
  }

describe('given an application approval store, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of approvalStoreContract(mapApprovalStore)) it(name, run)
})

describe('check an approval store with the contract', () => {
  it('given approvalStoreContract, when it runs against the store and a broken store that ignores version, then the store passes every case, including the conflict on put of an existing id and a second claimRun on the same version, and the broken store fails exactly the compare-and-set cases', async () => {
    const names = approvalStoreContract(mapApprovalStore).map((c) => c.name)
    expect(names).toContainEqual(expect.stringMatching(/^put: .*existing requestId/))
    expect(names).toContainEqual(
      expect.stringMatching(/^claimRun: a second claimRun on the same version/),
    )
    expect(await failing(approvalStoreContract(mapApprovalStore))).toEqual([])

    const versionBlind = broken((inner) => ({
      async answer(requestId, _version, update) {
        const stored = await inner.get(requestId)
        return inner.answer(requestId, stored?.version ?? 0, update)
      },
      async claimRun(runId, _version) {
        const run = await inner.loadRun(runId)
        return inner.claimRun(runId, run?.version ?? 0)
      },
    }))
    const compareAndSet = names.filter((name) => name.includes('compare-and-set'))
    expect(compareAndSet).toHaveLength(2)
    expect(await failing(approvalStoreContract(versionBlind))).toEqual(compareAndSet)
  })

  it('given a store that lets a claimed run be claimed again on the same version, when the contract runs, then the second-claim case fails, so two resumes cannot both continue one run', async () => {
    const reclaiming = broken((inner) => ({
      async claimRun(runId, version) {
        const claim = await inner.claimRun(runId, version)
        return claim.kind === 'conflict' && claim.run.version === version
          ? { kind: 'ok', run: claim.run }
          : claim
      },
    }))
    expect(await failing(approvalStoreContract(reclaiming))).toEqual([
      expect.stringMatching(/^claimRun: a second claimRun on the same version returns conflict/),
    ])
  })

  it('given stores that drop effect or requestReason, when the contract runs, then each fails the case that keeps both fields', async () => {
    const kept = /^put: keeps the effect and the requestReason/
    const dropping = (field: 'effect' | 'requestReason') =>
      broken((inner) => ({ put: (record) => inner.put(without(field)(record)) }))
    expect(await failing(approvalStoreContract(dropping('requestReason')))).toEqual([
      expect.stringMatching(kept),
    ])
    const withoutEffect = await failing(approvalStoreContract(dropping('effect')))
    expect(withoutEffect.filter((name) => kept.test(name))).toHaveLength(1)
  })

  it('given stores that drop elicitation, content or action, when the contract runs, then each fails the case that keeps the three fields', async () => {
    const kept = /^answer: keeps the elicitation, and the content and action of the answer/
    for (const field of ['elicitation', 'content', 'action'] as const) {
      // Stores records without the field, and loses it again from each answered record.
      const dropping = broken((inner) => ({
        put: (record) => inner.put(without(field)(record)),
        async answer(requestId, version, update) {
          const result = await inner.answer(requestId, version, update)
          return result.kind === 'missing'
            ? result
            : { ...result, record: without(field)(result.record) }
        },
      }))
      const failed = await failing(approvalStoreContract(dropping))
      expect(
        failed.filter((name) => kept.test(name)),
        field,
      ).toHaveLength(1)
    }
  })

  it('given a store that drops outcomeUnknown, when the contract runs, then it fails only the case that keeps it', async () => {
    const dropping = broken((inner) => ({
      put: (record) => inner.put(without('outcomeUnknown')(record)),
    }))
    expect(await failing(approvalStoreContract(dropping))).toEqual([
      expect.stringMatching(/^put: keeps outcomeUnknown/),
    ])
  })
})
