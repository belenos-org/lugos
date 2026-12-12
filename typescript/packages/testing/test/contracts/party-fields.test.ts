// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The store contracts keep who asked and who approved (ADR 0030, section 5): a store with one
// column per field would drop in silence the fields it does not know.
import type { ApprovalRecord, ApprovalStore, RunRecord, RunStore } from '@lugos/core'
import { approvalStoreContract, runStoreContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { fixtureApprovalStore } from './support/memory-approval-store.ts'
import { referenceRunStore } from './support/run-stores.ts'

/** The names of the cases that fail. */
async function failed(cases: ReturnType<typeof runStoreContract>): Promise<string[]> {
  const names = await Promise.all(
    cases.map(({ name, run }) =>
      run().then(
        () => '',
        () => name,
      ),
    ),
  )
  return names.filter((name) => name !== '')
}

/** The reference approval store, whose answered records go through `keep`. */
function approvals(keep: (record: ApprovalRecord) => ApprovalRecord = (record) => record) {
  const store = fixtureApprovalStore()
  const kept = (record: ApprovalRecord | undefined) => record && keep(record)
  const reads: ApprovalStore = {
    ...store,
    get: async (requestId) => kept(await store.get(requestId)),
    async answer(...args) {
      const written = await store.answer(...args)
      return written.kind === 'missing' ? written : { ...written, record: keep(written.record) }
    },
  }
  return reads
}

/** The reference run store, whose created records lose their parties. */
function forgetfulRuns(): RunStore {
  const store = referenceRunStore()
  return { ...store, create: ({ parties: _, ...record }: RunRecord) => store.create(record) }
}

describe('the fields of parties in the store contracts', () => {
  it('given a run store that drops parties and approval stores that drop the approver or the authorization, when the contracts run, then each fails a case that names the fields, and stores that keep them pass every case', async () => {
    expect(await failed(runStoreContract(() => referenceRunStore()))).toEqual([])
    expect(await failed(runStoreContract(forgetfulRuns))).toEqual([
      expect.stringContaining('parties'),
    ])
    expect(await failed(approvalStoreContract(() => approvals()))).toEqual([])
    for (const keep of [
      ({ approver: _, ...record }: ApprovalRecord) => record,
      ({ authorization: _, ...record }: ApprovalRecord) => record,
    ]) {
      expect(await failed(approvalStoreContract(() => approvals(keep)))).toEqual([
        expect.stringContaining('approver and the authorization'),
      ])
    }
  })
})
