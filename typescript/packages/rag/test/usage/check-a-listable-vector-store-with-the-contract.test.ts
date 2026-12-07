// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: give a vector store adapter `listDocuments`, so that an application can find every
// document to erase or re-index, and check it with listableVectorPortContract (ADR 0020,
// section 7). The adapter here wraps memoryVectorPort as a store adapter wraps its client.
import type { ListableVectorPort } from '@lugos/rag'
import { memoryVectorPort } from '@lugos/testing'
import {
  type ContractCase,
  type ListableVectorPortShape,
  listableVectorPortContract,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A vector store adapter that implements ListableVectorPort. */
function listableStore(): ListableVectorPort {
  const store = memoryVectorPort()
  return {
    replaceDocument: (document) => store.replaceDocument(document),
    fingerprint: (documentId) => store.fingerprint(documentId),
    deleteDocument: (documentId) => store.deleteDocument(documentId),
    query: (query) => store.query(query),
    listDocuments: (query) => store.listDocuments(query),
  }
}

describe('check a listable vector store with the contract', () => {
  it('FR-FU12: given an adapter that implements ListableVectorPort, when listableVectorPortContract runs against it, then it passes every case, and an application pages through it to erase every document', async () => {
    expectTypeOf<ListableVectorPort>().toEqualTypeOf<ListableVectorPortShape>()
    const cases: readonly ContractCase[] = listableVectorPortContract(listableStore)
    expect(cases).toHaveLength(4)
    for (const { run } of cases) await run()

    const vectors = listableStore()
    for (const documentId of ['guide', 'faq', 'terms']) {
      await vectors.replaceDocument({ documentId, fingerprint: `${documentId}-v1`, chunks: [] })
    }
    // Erase page by page: a document deleted after its page is listed does not fail the paging.
    let cursor: string | undefined
    do {
      const page = await vectors.listDocuments({ limit: 2, cursor })
      for (const { documentId } of page.items) await vectors.deleteDocument(documentId)
      cursor = page.cursor
    } while (cursor !== undefined)
    expect(await vectors.listDocuments({ limit: 10 })).toEqual({ items: [] })
  })
})
