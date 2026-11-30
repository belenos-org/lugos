// SPDX-License-Identifier: CECILL-C
// The contract half of FR-H7: approvalStoreContract passes against an in-memory fixture store
// and fails its compare-and-set cases against a planted store that ignores `version`. FR-H7
// itself runs against @lugos/hitl's memoryApprovalStore, in that package.
import type { ApprovalStore } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { approvalStoreContract, type ContractCase } from '../../src/contracts.ts'
import { fixtureApprovalStore } from '../support/memory-approval-store.ts'

const outcomes = async (cases: readonly ContractCase[]) =>
  Promise.all(
    cases.map(async ({ name, run }) => ({
      name,
      passed: await run().then(
        () => true,
        () => false,
      ),
    })),
  )

/** A store that answers and claims with whatever version it holds, ignoring the caller's. */
function versionBlindStore(): ApprovalStore {
  const inner = fixtureApprovalStore()
  return {
    ...inner,
    async answer(requestId, _version, update) {
      const stored = await inner.get(requestId)
      return inner.answer(requestId, stored?.version ?? 0, update)
    },
    async claimRun(runId, _version) {
      const run = await inner.loadRun(runId)
      return inner.claimRun(runId, run?.version ?? 0)
    },
  }
}

describe('approvalStoreContract', () => {
  it('given approvalStoreContract, when it runs against a fixture store and a planted store that ignores version, then the fixture passes every case, including the conflict on put of an existing id and a second claimRun on the same version, and the planted store fails exactly the compare-and-set cases', async () => {
    const cases = approvalStoreContract(fixtureApprovalStore)
    const names = cases.map((c) => c.name)
    expect(names.some((name) => /^put: .*existing requestId/.test(name))).toBe(true)
    expect(
      names.some((name) => /^claimRun: a second claimRun on the same version/.test(name)),
    ).toBe(true)
    const honest = await outcomes(cases)
    expect(honest.filter((outcome) => !outcome.passed)).toEqual([])

    const planted = await outcomes(approvalStoreContract(versionBlindStore))
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    const compareAndSet = names.filter((name) => name.includes('compare-and-set'))
    expect(compareAndSet).toHaveLength(2)
    expect(failed).toEqual(compareAndSet)
  })
})
