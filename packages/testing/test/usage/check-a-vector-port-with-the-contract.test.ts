// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check a vector store adapter with vectorPortContract before an agent retrieves through
// it (docs/guides/testing.md, "The steps", step 5). `makePort()` returns a fresh, empty port of
// 3-dimensional vectors. memoryVectorPort passes; each broken port below fails the case that
// names its bug.
import type { FilterClause, VectorPort } from '@lugos/core'
import { memoryVectorPort } from '@lugos/testing'
import { type ContractCase, vectorPortContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

describe('given memoryVectorPort, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of vectorPortContract(memoryVectorPort)) it(name, run)
})

describe('check a vector port with the contract', () => {
  it('FR-R6: given vectorPortContract, when it runs against memoryVectorPort and a planted port that merges filters, then the first passes and the planted port fails the filter case', async () => {
    const cases = vectorPortContract(memoryVectorPort)
    expect(cases.length).toBeGreaterThanOrEqual(6)
    expect(await failing(cases)).toEqual([])

    /** Merges the clauses into one object, so a later clause replaces an earlier key. */
    const merging = (): VectorPort => {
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
    const failed = await failing(vectorPortContract(merging))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatch(/^filter: .*conflicting/)
  })

  it('given a port that upserts the new chunks before it prunes the old ones, when a query runs during replaceDocument, then it sees a mix of both versions and the replaceDocument case fails', async () => {
    const upserting = (): VectorPort => {
      const inner = memoryVectorPort()
      const held = new Map<string, Parameters<VectorPort['replaceDocument']>[0]>()
      return {
        ...inner,
        async replaceDocument(document) {
          const kept = (held.get(document.documentId)?.chunks ?? []).filter(
            (old) => !document.chunks.some((chunk) => chunk.id === old.id),
          )
          held.set(document.documentId, document)
          await inner.replaceDocument({ ...document, chunks: [...kept, ...document.chunks] })
          await new Promise((resolve) => setTimeout(resolve, 0))
          await inner.replaceDocument(document)
        },
      }
    }
    expect(await failing(vectorPortContract(upserting))).toEqual([
      'replaceDocument: the old chunks disappear and the new ones appear together',
    ])
  })

  it('given a port that ignores topK, when the contract runs, then the query case fails', async () => {
    const unbounded = (): VectorPort => {
      const inner = memoryVectorPort()
      return { ...inner, query: (query) => inner.query({ ...query, topK: 1_000 }) }
    }
    expect(await failing(vectorPortContract(unbounded))).toEqual([
      expect.stringMatching(/^query: returns at most topK hits/),
    ])
  })
})
