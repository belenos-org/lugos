// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The contract half of FR-H7: approvalStoreContract passes against an in-memory fixture store
// and fails its compare-and-set cases against a planted store that ignores `version`. FR-H7
// itself runs against @lugos/hitl's memoryApprovalStore, in that package. The contract half of
// FR-H8: a planted store that drops `effect` or `requestReason` fails the case that keeps them.
// The planted-store half of FR-ASK4 (whose test runs in @lugos/hitl): a planted store that drops
// `elicitation`, `content` or `action` fails the case that keeps them. The planted-store half of
// FR-DU3 (whose test runs against memoryApprovalStore in @lugos/hitl): a planted store that drops
// `outcomeUnknown` fails the case that keeps it.
import type { ApprovalRecord, ApprovalStore } from '@lugos/core'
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

  it('given approvalStoreContract, when it runs against planted stores that drop effect or requestReason, then each fails the case that keeps both fields, and the fixture passes it', async () => {
    const dropping = (field: 'effect' | 'requestReason') => (): ApprovalStore => {
      const inner = fixtureApprovalStore()
      const drop = (record: ApprovalRecord): ApprovalRecord => {
        const { [field]: _, ...kept } = record
        return kept
      }
      return { ...inner, put: (record) => inner.put(drop(record)) }
    }
    const kept = /^put: keeps the effect and the requestReason/
    const failedOf = async (makeStore: () => ApprovalStore) =>
      (await outcomes(approvalStoreContract(makeStore)))
        .filter((outcome) => !outcome.passed)
        .map((outcome) => outcome.name)
    expect((await failedOf(fixtureApprovalStore)).filter((name) => kept.test(name))).toEqual([])
    expect((await failedOf(dropping('requestReason'))).map((name) => kept.test(name))).toEqual([
      true,
    ])
    const withoutEffect = await failedOf(dropping('effect'))
    expect(withoutEffect.filter((name) => kept.test(name))).toHaveLength(1)
  })

  it('given approvalStoreContract, when it runs against planted stores that drop elicitation, content or action, then each fails the case that keeps the three fields, and the fixture passes it', async () => {
    type Field = 'elicitation' | 'content' | 'action'
    const drop =
      (field: Field) =>
      (record: ApprovalRecord): ApprovalRecord => {
        const { [field]: _, ...kept } = record
        return kept
      }
    /** Stores records without the field, and loses it again from each answered record. */
    const dropping = (field: Field) => (): ApprovalStore => {
      const inner = fixtureApprovalStore()
      const without = drop(field)
      return {
        ...inner,
        put: (record) => inner.put(without(record)),
        async answer(requestId, version, update) {
          const result = await inner.answer(requestId, version, update)
          return result.kind === 'missing' ? result : { ...result, record: without(result.record) }
        },
      }
    }
    const kept = /^answer: keeps the elicitation, and the content and action of the answer/
    const failedOf = async (makeStore: () => ApprovalStore) =>
      (await outcomes(approvalStoreContract(makeStore)))
        .filter((outcome) => !outcome.passed)
        .map((outcome) => outcome.name)
    const fixture = await outcomes(approvalStoreContract(fixtureApprovalStore))
    expect(fixture.filter((outcome) => kept.test(outcome.name))).toEqual([
      { name: expect.stringMatching(kept), passed: true },
    ])
    for (const field of ['elicitation', 'content', 'action'] as const) {
      expect(
        (await failedOf(dropping(field))).filter((name) => kept.test(name)),
        field,
      ).toHaveLength(1)
    }
  })

  it('given approvalStoreContract, when it runs against a planted store that drops outcomeUnknown, then the planted store fails the case that keeps it, and the fixture passes it', async () => {
    const without = (record: ApprovalRecord): ApprovalRecord => {
      const { outcomeUnknown: _, ...kept } = record
      return kept
    }
    const dropping = (): ApprovalStore => {
      const inner = fixtureApprovalStore()
      return { ...inner, put: (record) => inner.put(without(record)) }
    }
    const kept = /^put: keeps outcomeUnknown/
    const fixture = await outcomes(approvalStoreContract(fixtureApprovalStore))
    expect(fixture.filter((outcome) => kept.test(outcome.name))).toEqual([
      { name: expect.stringMatching(kept), passed: true },
    ])
    const planted = await outcomes(approvalStoreContract(dropping))
    expect(planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)).toEqual([
      expect.stringMatching(kept),
    ])
  })
})
