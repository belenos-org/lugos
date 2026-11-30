// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-R6 (contract half): the VectorPort contract passes against memoryVectorPort and fails the
// filter case against a planted port that merges filter clauses into one object.
import type { FilterClause, VectorPort } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type ContractCase, vectorPortContract } from '../../src/contracts.ts'
import { memoryVectorPort } from '../../src/index.ts'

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

/** A port that merges the clauses as objects, so a later clause replaces an earlier key. */
function mergingPort(): VectorPort {
  const inner = memoryVectorPort()
  return {
    ...inner,
    query(query) {
      const merged: { [key: string]: FilterClause[string] } = {}
      for (const clause of query.filter) Object.assign(merged, clause)
      return inner.query({ ...query, filter: [merged] })
    },
  }
}

describe('vectorPortContract', () => {
  it('FR-R6: given vectorPortContract, when it runs against memoryVectorPort and a planted port that merges filters, then the first passes and the planted port fails the filter case', async () => {
    const honest = await outcomes(vectorPortContract(memoryVectorPort))
    expect(honest.length).toBeGreaterThanOrEqual(6)
    expect(honest.filter((outcome) => !outcome.passed)).toEqual([])

    const planted = await outcomes(vectorPortContract(mergingPort))
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatch(/^filter: .*conflicting/)
  })
})
