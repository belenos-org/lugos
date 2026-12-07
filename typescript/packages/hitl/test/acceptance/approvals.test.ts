// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference memory store against the shared ApprovalStore contract (ADR 0004, section 4):
// FR-H7 and FR-DU3. FR-H1 to FR-H6 are carried by the usage tests in test/usage/.
import type { ApprovalStore } from '@lugos/core'
import { approvalStoreContract, type ContractCase } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { memoryApprovalStore } from '../../src/index.ts'

/** Whether each contract case passed, by name. */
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

/** A planted store that answers and claims with whatever version it holds, ignoring the caller's. */
function versionBlindStore(): ApprovalStore {
  const inner = memoryApprovalStore()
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

describe('memoryApprovalStore', () => {
  it('FR-H7: given approvalStoreContract, when it runs against memoryApprovalStore and a planted store that ignores version, then the first passes, including the conflict on put of an existing id and a second claimRun on the same version, and the planted store fails the compare-and-set cases', async () => {
    const cases = approvalStoreContract(memoryApprovalStore)
    const names = cases.map((c) => c.name)
    expect(names.some((name) => /^put: .*existing requestId/.test(name))).toBe(true)
    expect(
      names.some((name) => /^claimRun: a second claimRun on the same version/.test(name)),
    ).toBe(true)
    expect((await outcomes(cases)).filter((outcome) => !outcome.passed)).toEqual([])

    const planted = await outcomes(approvalStoreContract(versionBlindStore))
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    const compareAndSet = names.filter((name) => name.includes('compare-and-set'))
    expect(compareAndSet).toHaveLength(2)
    expect(failed).toEqual(compareAndSet)
  })

  it('FR-DU3: given approvalStoreContract, when it runs against a planted store that drops outcomeUnknown, then the planted store fails the new case; memoryApprovalStore passes it', async () => {
    const cases = approvalStoreContract(memoryApprovalStore)
    const kept = cases.map((c) => c.name).filter((name) => /^put: keeps outcomeUnknown/.test(name))
    expect(kept).toHaveLength(1)
    expect((await outcomes(cases)).filter((outcome) => !outcome.passed)).toEqual([])

    const dropping = (): ApprovalStore => {
      const inner = memoryApprovalStore()
      return {
        ...inner,
        put: ({ outcomeUnknown: _, ...record }) => inner.put(record),
      }
    }
    const planted = await outcomes(approvalStoreContract(dropping))
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    expect(failed).toEqual(kept)
  })
})
