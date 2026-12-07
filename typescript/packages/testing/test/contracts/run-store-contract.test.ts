// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RS1: runStoreContract passes against a reference store written in the test and fails at
// least one case against each planted store. FR-RS2 runs it against @lugos/hitl's stores.

import { type ContractCase, runStoreContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { plantedRunStores, referenceRunStore } from './support/run-stores.ts'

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

describe('runStoreContract', () => {
  it("FR-RS1: given runStoreContract, when it runs against a reference store written in the test, and against planted stores: one whose `create` overwrites; one whose `acquire` ignores a live lease, ignores a stale version, acquires an `ended` run or does not increment the version; one whose `write` ignores fencing after a takeover or changes an `ended` record; one that appends a journal entry instead of replacing it by key; one that drops an entry's outcome or `attempt`; one that reads, modifies and writes the whole record, so that one of two concurrent writes is lost, then the reference store passes every case, including two `write`s of distinct entries run with `Promise.all` and records equal after a JSON round trip; each planted store fails at least one case", async () => {
    const reference = await outcomes(runStoreContract(() => referenceRunStore()))
    const names = reference.map((outcome) => outcome.name)
    expect(names).toContainEqual(expect.stringMatching(/concurrent writes.*both persist/))
    expect(names).toContainEqual(expect.stringMatching(/JSON round trip/))
    expect(reference.filter((outcome) => !outcome.passed)).toEqual([])

    expect(Object.keys(plantedRunStores)).toHaveLength(11)
    for (const [plant, makeStore] of Object.entries(plantedRunStores)) {
      const failed = (await outcomes(runStoreContract(makeStore))).filter((o) => !o.passed)
      expect(failed.length, plant).toBeGreaterThan(0)
    }
  })
})
