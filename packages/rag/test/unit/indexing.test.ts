// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// indexDocuments: metadata changes, empty documents, chunk metadata and invalid embedders.
import type { EmbeddingPort } from '@lugos/core'
import { LugosConfigError, LugosError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { indexDocuments } from '../../src/index.ts'
import { countingEmbedder, recordingVectors } from '../support/doubles.ts'

const chunking = { size: 40, overlap: 0 }

describe('indexDocuments', () => {
  it('re-indexes a document whose metadata changed, and gives each chunk the metadata and its heading path', async () => {
    const embedder = countingEmbedder()
    const vectors = recordingVectors()
    const index = (status: string) =>
      indexDocuments({
        embedder,
        vectors,
        chunking,
        documents: [{ documentId: 'd', text: '# T\n\nbody', metadata: { status } }],
      })
    await index('draft')
    expect(await index('draft')).toEqual({ indexed: [], unchanged: ['d'] })
    expect(await index('published')).toEqual({ indexed: ['d'], unchanged: [] })
    const [vector = []] = (
      await embedder.embed({ values: ['body'], signal: new AbortController().signal })
    ).embeddings
    const [hit] = await vectors.query({ vector, topK: 1, filter: [{ status: 'published' }] })
    expect(hit?.metadata).toEqual({ status: 'published', headingPath: ['T'] })
  })

  it('replaces a document that became empty without an embedding call', async () => {
    const embedder = countingEmbedder()
    const vectors = recordingVectors()
    await indexDocuments({
      embedder,
      vectors,
      chunking,
      documents: [{ documentId: 'd', text: '' }],
    })
    expect(embedder.calls).toEqual([])
    expect(vectors.writes).toEqual([{ kind: 'replace', documentId: 'd', ids: [] }])
  })

  it('throws LugosError embedding_invalid when the embedder returns a wrong count, and LugosConfigError for invalid chunk options', async () => {
    const short: EmbeddingPort = { id: 'short', embed: async () => ({ embeddings: [] }) }
    const vectors = recordingVectors()
    const documents = [{ documentId: 'd', text: 'some text' }]
    const failed = indexDocuments({ embedder: short, vectors, chunking, documents })
    await expect(failed).rejects.toThrow(LugosError)
    await expect(
      indexDocuments({ embedder: short, vectors, chunking, documents }),
    ).rejects.toMatchObject({ code: 'embedding_invalid' })
    expect(vectors.writes).toEqual([])
    await expect(
      indexDocuments({ embedder: short, vectors, chunking: { size: 4, overlap: 4 }, documents }),
    ).rejects.toThrow(LugosConfigError)
  })
})
