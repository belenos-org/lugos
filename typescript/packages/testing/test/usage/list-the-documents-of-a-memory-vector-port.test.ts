// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: page through every document a memoryVectorPort holds, to erase or re-index them (ADR 0020,
// section 7). `listDocuments({ limit, cursor })` answers at most `limit` documents with their
// fingerprints, in ascending order of document id by Unicode code point, and a cursor while
// documents remain.
import { LugosConfigError } from '@lugos/core'
import { type ListableVectorPortShape, memoryVectorPort } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A memory port holding one chunk for each id, stored with the fingerprint `<id>-v1`. */
async function holding(documentIds: readonly string[]): Promise<ListableVectorPortShape> {
  const port = memoryVectorPort()
  for (const documentId of documentIds) {
    await port.replaceDocument({
      documentId,
      fingerprint: `${documentId}-v1`,
      chunks: [
        { id: `${documentId}#0`, documentId, content: documentId, metadata: {}, vector: [1] },
      ],
    })
  }
  return port
}

const listed = (...documentIds: string[]) =>
  documentIds.map((documentId) => ({ documentId, fingerprint: `${documentId}-v1` }))

describe('list the documents of a memory vector port', () => {
  it('FR-FU11: given memoryVectorPort holding five documents, when listDocuments pages with limit 2 to the end, then each document id appears exactly once with its fingerprint, in ascending code-point order, and the last page has no cursor', async () => {
    // U+FF5A comes before U+1F600 by code point, although its UTF-16 unit is the greater one.
    const port = await holding(['b', '\u{FF5A}', '\u{1F600}', 'a', 'B'])
    expectTypeOf(port).toEqualTypeOf<ListableVectorPortShape>()

    const first = await port.listDocuments({ limit: 2 })
    expect(first.items).toEqual(listed('B', 'a'))
    expect(first.cursor).toEqual(expect.any(String))
    const second = await port.listDocuments({ limit: 2, cursor: first.cursor })
    expect(second.items).toEqual(listed('b', '\u{FF5A}'))
    expect(second.cursor).toEqual(expect.any(String))
    const last = await port.listDocuments({ limit: 2, cursor: second.cursor })
    expect(last).toEqual({ items: listed('\u{1F600}') })
  })

  it('FR-FU11: given memoryVectorPort holding five documents, when a document is deleted between two pages, then it is not listed and the paging does not fail', async () => {
    const port = await holding(['a', 'b', 'c', 'd', 'e'])
    const first = await port.listDocuments({ limit: 2 })
    expect(first.items).toEqual(listed('a', 'b'))
    // The last document listed, which the cursor names, and one not listed yet.
    await port.deleteDocument('b')
    await port.deleteDocument('d')
    expect(await port.listDocuments({ limit: 2, cursor: first.cursor })).toEqual({
      items: listed('c', 'e'),
    })
  })

  it('FR-FU11: given memoryVectorPort holding five documents, when limit is 0, 1,001 or not an integer, then each is refused with config_invalid before any read', async () => {
    const port = await holding(['a', 'b', 'c', 'd', 'e'])
    for (const limit of [0, 1_001, 1.5]) {
      const refusal = port.listDocuments({ limit })
      await expect(refusal).rejects.toThrow(LugosConfigError)
      await expect(refusal).rejects.toMatchObject({ code: 'config_invalid' })
    }
    expect((await port.listDocuments({ limit: 1_000 })).items).toHaveLength(5)
  })
})
