// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: index documents into your vector store, and index them again when they change.
// The guide runs a first indexing and a second one that finds nothing changed:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#failure-cases
// These tests show what is re-embedded, what each stored chunk holds, and how indexing fails.
import type { EmbeddingPort, VectorPort } from '@lugos/core'
import { LugosConfigError, LugosError } from '@lugos/core'
import {
  chunkMarkdown,
  type IndexOptions,
  type IndexReport,
  indexDocuments,
  type SourceDocument,
} from '@lugos/rag'
import { hashEmbedder, memoryVectorPort } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('index documents', () => {
  it('FR-R5: given an indexed document, when it is indexed again unchanged and then changed, then unchanged makes 0 embedding calls and no write, and changed is re-embedded and replaced atomically with ids <documentId>#<index>', async () => {
    // The embedding model and the vector store, wrapped to record the work they are given.
    const model = hashEmbedder({ dimensions: 64 })
    const embedded: string[][] = []
    const embedder: EmbeddingPort = {
      id: model.id,
      embed(request) {
        embedded.push([...request.values])
        return model.embed(request)
      },
    }
    const store = memoryVectorPort()
    const written: { documentId: string; ids: string[] }[] = []
    const vectors: VectorPort = {
      replaceDocument(document) {
        written.push({
          documentId: document.documentId,
          ids: document.chunks.map((chunk) => chunk.id),
        })
        return store.replaceDocument(document)
      },
      fingerprint: (documentId) => store.fingerprint(documentId),
      deleteDocument: (documentId) => store.deleteDocument(documentId),
      query: (query) => store.query(query),
    }
    const chunking = { size: 60, overlap: 10 }
    const text =
      '# Café\n\nWe open at eight and serve breakfast until eleven, every day of the week.\n\n' +
      '## Menu\n\nCoffee, tea, croissants and a soup of the day.'
    const index = (documentText: string): Promise<IndexReport> =>
      indexDocuments({
        embedder,
        vectors,
        chunking,
        documents: [{ documentId: 'cafe', text: documentText, metadata: { status: 'published' } }],
      })

    expect(await index(text)).toEqual({ indexed: ['cafe'], unchanged: [] })
    embedded.length = 0
    written.length = 0

    // The same text saved by another editor: decomposed accents and Windows line endings.
    expect(await index(text.normalize('NFD').replaceAll('\n', '\r\n'))).toEqual({
      indexed: [],
      unchanged: ['cafe'],
    })
    expect(embedded).toEqual([])
    expect(written).toEqual([])

    const changed = `${text}\n\n## Hours\n\nClosed on public holidays.`
    expect(await index(changed)).toEqual({ indexed: ['cafe'], unchanged: [] })
    const contents = chunkMarkdown(changed, chunking).map((chunk) => chunk.content)
    expect(embedded).toEqual([contents]) // one embedding call for the whole document
    const ids = ['cafe#0', 'cafe#1', 'cafe#2', 'cafe#3'] // `${documentId}#${index}`, from 0
    expect(contents).toHaveLength(ids.length)
    expect(written).toEqual([{ documentId: 'cafe', ids }]) // one atomic replacement
    const [vector = []] = (
      await model.embed({ values: ['breakfast'], signal: new AbortController().signal })
    ).embeddings
    const stored = await store.query({ vector, topK: 100, filter: [] })
    expect(stored.map((hit) => hit.id).sort()).toEqual([...ids].sort())
  })

  it('given two indexed documents, when the corpus is indexed again with the first unchanged, the second edited and a new third added, then the report lists the edited and new documents as indexed and the first as unchanged, in input order', async () => {
    const options = {
      embedder: hashEmbedder({ dimensions: 64 }),
      vectors: memoryVectorPort(),
      chunking: { size: 200, overlap: 20 },
    }
    const faq: SourceDocument = { documentId: 'faq', text: '# FAQ\n\nAsk us anything.' }
    const hours: SourceDocument = { documentId: 'hours', text: '# Hours\n\nOpen at eight.' }
    const menu: SourceDocument = { documentId: 'menu', text: '# Menu\n\nSoup of the day.' }
    await indexDocuments({ ...options, documents: [faq, hours] })

    const report = await indexDocuments({
      ...options,
      documents: [faq, { ...hours, text: '# Hours\n\nOpen at nine.' }, menu],
    })

    expect(report).toEqual({ indexed: ['hours', 'menu'], unchanged: ['faq'] })
  })

  it('given an indexed draft, when it is published, re-chunked with another size or embedded by another model, then it is indexed again each time, and each stored chunk carries the document metadata and its heading path, so a filter on the metadata finds it', async () => {
    const vectors = memoryVectorPort()
    const embedder = hashEmbedder({ dimensions: 64 })
    const draft: SourceDocument = {
      documentId: 'tides',
      text: '# Tides\n\nTides follow the Moon.',
      metadata: { status: 'draft', author: 'ana', review: [{ by: 'li', at: 1 }] },
    }
    const options: IndexOptions = {
      embedder,
      vectors,
      chunking: { size: 200, overlap: 20 },
      documents: [draft],
    }
    await indexDocuments(options)

    // The same metadata in another key order is the same document.
    const reordered = {
      ...draft,
      metadata: { review: [{ at: 1, by: 'li' }], author: 'ana', status: 'draft' },
    }
    expect(await indexDocuments({ ...options, documents: [reordered] })).toEqual({
      indexed: [],
      unchanged: ['tides'],
    })

    const published = { ...draft, metadata: { status: 'published', author: 'ana' } }
    const again = { ...options, documents: [published] }
    expect(await indexDocuments(again)).toEqual({ indexed: ['tides'], unchanged: [] })
    const [vector = []] = (
      await embedder.embed({ values: ['Moon'], signal: new AbortController().signal })
    ).embeddings
    const [hit] = await vectors.query({ vector, topK: 1, filter: [{ status: 'published' }] })
    expect(hit).toMatchObject({
      id: 'tides#0',
      documentId: 'tides',
      content: 'Tides follow the Moon.',
      metadata: { status: 'published', author: 'ana', headingPath: ['Tides'] },
    })

    const resized = { ...again, chunking: { size: 100, overlap: 20 } }
    expect(await indexDocuments(resized)).toEqual({ indexed: ['tides'], unchanged: [] })
    expect(
      await indexDocuments({ ...resized, chunking: { size: 100, overlap: 10 } }),
    ).toMatchObject({ indexed: ['tides'] })

    const newModel = hashEmbedder({ dimensions: 64, id: 'hash:64:v2' })
    expect(
      await indexDocuments({
        ...resized,
        chunking: { size: 100, overlap: 10 },
        embedder: newModel,
      }),
    ).toEqual({ indexed: ['tides'], unchanged: [] })
    expectTypeOf(indexDocuments).returns.resolves.toEqualTypeOf<IndexReport>()
  })

  it('given an embedder that returns fewer or more embeddings than chunks, when documents are indexed, then indexing rejects with LugosError embedding_invalid and writes nothing of the document; invalid chunk options reject with LugosConfigError', async () => {
    const vectors = memoryVectorPort()
    const documents = [{ documentId: 'faq', text: 'One short paragraph.' }]
    const chunking = { size: 100, overlap: 0 }
    const returning = (count: number): EmbeddingPort => ({
      id: `returns-${count}`,
      embed: async () => ({ embeddings: Array.from({ length: count }, () => [1, 0]) }),
    })

    for (const embedder of [returning(0), returning(2)]) {
      const failed = indexDocuments({ embedder, vectors, chunking, documents })
      await expect(failed).rejects.toThrow(LugosError)
      await expect(failed).rejects.toMatchObject({ code: 'embedding_invalid' })
      expect(await vectors.fingerprint('faq')).toBeUndefined()
    }

    await expect(
      indexDocuments({
        embedder: returning(1),
        vectors,
        chunking: { size: 100, overlap: 100 },
        documents,
      }),
    ).rejects.toThrow(LugosConfigError)
  })

  it('given a signal that the application aborts, when documents are indexed, then the embedder receives that signal and indexing rejects with its reason', async () => {
    const model = hashEmbedder({ dimensions: 16 })
    // An embedding adapter stops when its signal is aborted, as a fetch does.
    const embedder: EmbeddingPort = {
      id: model.id,
      async embed(request) {
        request.signal.throwIfAborted()
        return model.embed(request)
      },
    }
    const shutdown = new AbortController()
    const reason = new Error('the server is shutting down')
    shutdown.abort(reason)

    const indexing = indexDocuments({
      embedder,
      vectors: memoryVectorPort(),
      chunking: { size: 100, overlap: 0 },
      documents: [{ documentId: 'faq', text: 'One short paragraph.' }],
      signal: shutdown.signal,
    })

    await expect(indexing).rejects.toBe(reason)
  })

  it('given an indexed document whose text becomes empty, when it is indexed again, then its chunks are replaced by none without an embedding call, and the store keeps its new fingerprint', async () => {
    const model = hashEmbedder({ dimensions: 16 })
    let embeddingCalls = 0
    const embedder: EmbeddingPort = {
      id: model.id,
      embed(request) {
        embeddingCalls++
        return model.embed(request)
      },
    }
    const vectors = memoryVectorPort()
    const index = (text: string) =>
      indexDocuments({
        embedder,
        vectors,
        chunking: { size: 100, overlap: 0 },
        documents: [{ documentId: 'faq', text }],
      })
    await index('# FAQ\n\nAsk us anything.')
    const before = await vectors.fingerprint('faq')
    expect(before).toMatch(/^[0-9a-f]{64}$/) // a SHA-256, in hexadecimal
    embeddingCalls = 0

    expect(await index('')).toEqual({ indexed: ['faq'], unchanged: [] })

    expect(embeddingCalls).toBe(0)
    const [vector = []] = (
      await model.embed({ values: ['anything'], signal: new AbortController().signal })
    ).embeddings
    expect(await vectors.query({ vector, topK: 10, filter: [] })).toEqual([])
    expect(await vectors.fingerprint('faq')).not.toBe(before)
    expect(await index('')).toEqual({ indexed: [], unchanged: ['faq'] })
  })
})
