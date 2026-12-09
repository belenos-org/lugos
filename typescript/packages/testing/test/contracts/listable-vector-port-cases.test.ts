// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The listable vector port contract (ADR 0020, section 7): memoryVectorPort passes every case,
// and each planted port fails the case named for its fault. @lugos/rag runs the same contract
// through an adapter that implements its ListableVectorPort.
import { memoryVectorPort } from '@lugos/testing'
import {
  type ContractCase,
  type ListableVectorPortShape,
  listableVectorPortContract,
} from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

/** The names of the cases that reject. */
async function failing(cases: readonly ContractCase[]): Promise<string[]> {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

/** A memory port whose `listDocuments` is replaced. */
const planted =
  (list: (inner: ListableVectorPortShape) => ListableVectorPortShape['listDocuments']) =>
  (): ListableVectorPortShape => {
    const inner = memoryVectorPort()
    return { ...inner, listDocuments: list(inner) }
  }

describe('the listable vector port contract', () => {
  it('FR-FU12: given listableVectorPortContract and planted ports that repeat an id across pages, drop a document, ignore limit or list a wrong fingerprint, when the contract runs against each and against memoryVectorPort, then the memory port passes every case and each planted port fails the case named for its fault', async () => {
    const cases = listableVectorPortContract(memoryVectorPort)
    expect(cases).toHaveLength(6)
    expect(await failing(cases)).toEqual([])

    const faults: [string, ReturnType<typeof planted>][] = [
      [
        'listDocuments: no document is listed twice across the pages',
        // The cursor names the last document but one, so each page starts with a listed one.
        planted((inner) => async (query) => {
          const page = await inner.listDocuments(query)
          const back = page.items.at(-2)
          return page.cursor !== undefined && back ? { ...page, cursor: back.documentId } : page
        }),
      ],
      [
        'listDocuments: every document present for the whole paging is listed, and one deleted before its page is not',
        // Each page after the first loses its first document.
        planted((inner) => async (query) => {
          const page = await inner.listDocuments(query)
          return query.cursor === undefined ? page : { ...page, items: page.items.slice(1) }
        }),
      ],
      [
        'listDocuments: a page holds at most limit documents, and only the last page has no cursor',
        planted((inner) => (query) => inner.listDocuments({ ...query, limit: 1_000 })),
      ],
      [
        'listDocuments: each document is listed with the fingerprint it was last stored with',
        planted((inner) => async (query) => {
          const page = await inner.listDocuments(query)
          const items = page.items.map(({ documentId }) => ({ documentId, fingerprint: 'v1' }))
          return { ...page, items }
        }),
      ],
    ]
    for (const [name, port] of faults) {
      expect(cases.map((c) => c.name)).toContain(name)
      expect(await failing(listableVectorPortContract(port))).toContain(name)
    }
  })

  it('given a port that answers pages of one document and then an empty last page without a cursor, when listableVectorPortContract runs against it, then it passes every case', async () => {
    const short = planted((inner) => async (query) => {
      await inner.listDocuments(query)
      const { items } = await inner.listDocuments({ ...query, limit: 1 })
      const last = items.at(-1)
      return last ? { items, cursor: last.documentId } : { items }
    })
    expect(await failing(listableVectorPortContract(short))).toEqual([])
  })

  it('given a port that pages by two documents whatever the limit, when listableVectorPortContract runs against it, then it fails the case that pages with limits 1 and 3', async () => {
    const name =
      'listDocuments: with limits 1 and 3 too, a page holds at most limit documents, only the last page has no cursor, and every document is listed once'
    const byTwo = planted((inner) => async (query) => {
      await inner.listDocuments(query)
      return inner.listDocuments({ ...query, limit: 2 })
    })
    expect(listableVectorPortContract(memoryVectorPort).map((c) => c.name)).toContain(name)
    expect(await failing(listableVectorPortContract(byTwo))).toEqual([name])
  })

  it('given ports that accept a limit of 0, 1,001 or 1.5, when listableVectorPortContract runs against each, then each fails the case that refuses invalid limits', async () => {
    const name =
      'listDocuments: a limit of 0, 1,001 or 1.5 rejects with a LugosError coded config_invalid before any read'
    expect(listableVectorPortContract(memoryVectorPort).map((c) => c.name)).toContain(name)
    for (const bad of [0, 1_001, 1.5]) {
      const accepting = planted(
        (inner) => (query) =>
          inner.listDocuments(query.limit === bad ? { ...query, limit: 2 } : query),
      )
      expect(await failing(listableVectorPortContract(accepting))).toEqual([name])
    }
  })
})
