// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/rag entry point', () => {
  it('exports the retriever, the retrieval tool, the chunker, indexDocuments and the grounding guard', async () => {
    const entry = await import('@lugos/rag')
    expect(Object.keys(entry).sort()).toEqual([
      'chunkMarkdown',
      'groundedCitations',
      'indexDocuments',
      'retrievalTool',
      'retriever',
    ])
  })
})
