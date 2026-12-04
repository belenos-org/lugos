// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The rag fixtures (ADR 0018, section 13; FR-LANG30). `rag/hash-embedder.json`: each case
// `{ dimensions, request, embeddings, usage }` is what `hashEmbedder({ dimensions })` returns for
// `request` (its `values` and optional `dimensions`): texts with case, punctuation, accents,
// compatibility characters, digits, other scripts and none, so the tokens, the hash and the
// normalisation are pinned. `rag/retrieval.json`: `setup` gives the embedder's dimensions and the
// chunking; each `indexing` pass runs `indexDocuments` over `documents` on one memory vector port
// and holds its `report` and the `writes` the port received (`replaceDocument` with the
// fingerprint and every chunk, vector included); each `queries` entry runs a `retriever` built
// with `retriever` (its options; the mandatory filter is data) over that port with `query` (its
// text and options) and holds the `result`.
import type { EmbeddingRequest, VectorPort, VectorRecord } from '@lugos/core'
import { indexDocuments, retriever, type SourceDocument } from '@lugos/rag'
import { hashEmbedder, memoryVectorPort } from '@lugos/testing'
import { canonicalize } from '../canonical.ts'
import type { WireCase } from '../wire.ts'

const usage = (path: string) => `packages/${path}.test.ts`

export type RagFile = {
  readonly source: string
  readonly title: string
  readonly cases: readonly WireCase[]
}

const EMBEDDINGS: readonly [string, number, Omit<EmbeddingRequest, 'signal'>][] = [
  ['words', 16, { values: ['Bread rises with yeast'] }],
  ['case and punctuation', 16, { values: ['bread, RISES! with... yeast?'] }],
  ['shared and unshared words', 64, { values: ['the moon and the sun', 'the sun', 'flour'] }],
  ['digits and letters', 32, { values: ['Order A-1 shipped in 2026, 3 items'] }],
  ['accents, composed and decomposed', 32, { values: ['café crème', 'café crème'] }],
  ['compatibility characters (NFKC)', 32, { values: ['ﬁle Ｆｕｌｌ ①', 'file Full 1'] }],
  ['other scripts', 32, { values: ['Ελληνικά русский 日本語 العربية'] }],
  ['no token gives a zero vector', 8, { values: ['', '  ...  !?', '🙂 🎉'] }],
  ['one dimension', 1, { values: ['one two three'] }],
  ['dimensions asked by the request', 8, { values: ['bread and tides'], dimensions: 4 }],
]

/** The hash embedder cases. */
export async function hashEmbedderFile(): Promise<RagFile> {
  const cases: WireCase[] = []
  for (const [name, dimensions, request] of EMBEDDINGS) {
    const signal = new AbortController().signal
    const { embeddings, usage: used } = await hashEmbedder({ dimensions }).embed({
      ...request,
      signal,
    })
    cases.push({
      name,
      json: canonicalize({ dimensions, request, embeddings, usage: used ?? null }),
    })
  }
  return {
    source: usage('testing/test/usage/search-documents-without-an-embedding-model'),
    title:
      'given hashEmbedder, when it embeds texts, then each vector has the given size and length 1, is the same on every run, and texts sharing words are close whatever their case and punctuation',
    cases,
  }
}

const ARTICLES: readonly SourceDocument[] = [
  {
    documentId: 'bread',
    text: '# Bread\n\nBread rises with yeast, flour and water.\n\n## Crust\n\nA hot oven gives a dark crust.',
    metadata: { status: 'published', owner: 'bakery' },
  },
  {
    documentId: 'tides',
    text: '# Tides\n\nTides follow the Moon and the Sun.',
    metadata: { status: 'published', owner: 'harbour' },
  },
  {
    documentId: 'draft',
    text: '# Draft\n\nBread without yeast is flat bread.',
    metadata: { status: 'draft', owner: 'bakery' },
  },
]

type Query = {
  readonly retriever: {
    readonly mandatoryFilter: readonly { readonly [key: string]: string }[]
    readonly topK: number
    readonly minSimilarity?: number
    readonly sourceKeys?: readonly string[]
  }
  readonly query: {
    readonly text: string
    readonly filter?: readonly { readonly [key: string]: string }[]
  }
}

const QUERIES: readonly Query[] = [
  {
    retriever: { mandatoryFilter: [{ status: 'published' }], topK: 3 },
    query: { text: 'How does bread rise?' },
  },
  {
    retriever: {
      mandatoryFilter: [{ status: 'published' }],
      topK: 2,
      sourceKeys: ['headingPath', 'owner', 'missing'],
    },
    query: { text: 'bread crust oven' },
  },
  {
    retriever: { mandatoryFilter: [{ status: 'published' }], topK: 3 },
    query: { text: 'bread', filter: [{ owner: 'harbour' }] },
  },
  {
    retriever: { mandatoryFilter: [{ owner: 'bakery' }], topK: 5, minSimilarity: 0.3 },
    query: { text: 'flat bread without yeast' },
  },
  {
    retriever: { mandatoryFilter: [{ status: 'published' }], topK: 3, minSimilarity: 0.3 },
    query: { text: 'What is the capital of Peru?' },
  },
]

/** The indexing passes and the retrievals over one memory vector port. */
export async function retrievalFile(): Promise<{
  readonly source: string
  readonly title: string
  readonly setup: string
  readonly indexing: readonly { documents: string; report: string; writes: string }[]
  readonly queries: readonly { retriever: string; query: string; result: string }[]
}> {
  const setup = { dimensions: 64, chunking: { size: 60, overlap: 10 } }
  const embedder = hashEmbedder({ dimensions: setup.dimensions })
  const port = memoryVectorPort()
  let writes: { documentId: string; fingerprint: string; chunks: readonly VectorRecord[] }[] = []
  const vectors: VectorPort = {
    ...port,
    replaceDocument(document) {
      writes.push(document)
      return port.replaceDocument(document)
    },
  }
  const passes: readonly (readonly SourceDocument[])[] = [
    ARTICLES,
    // The first unchanged, the second edited, the third published.
    [
      ARTICLES[0] as SourceDocument,
      { ...(ARTICLES[1] as SourceDocument), text: '# Tides\n\nTides follow the Moon.' },
      { ...(ARTICLES[2] as SourceDocument), metadata: { status: 'published', owner: 'bakery' } },
    ],
  ]
  const indexing = []
  for (const documents of passes) {
    writes = []
    const report = await indexDocuments({ embedder, vectors, chunking: setup.chunking, documents })
    indexing.push({
      documents: canonicalize(documents),
      report: canonicalize(report),
      writes: canonicalize(writes),
    })
  }
  const queries = []
  for (const { retriever: options, query } of QUERIES) {
    const found = retriever({ embedder, vectors, ...options })
    const result = await found.retrieve(query.text, query.filter ? { filter: query.filter } : {})
    queries.push({
      retriever: canonicalize(options),
      query: canonicalize(query),
      result: canonicalize(result),
    })
  }
  return {
    source: usage('rag/test/usage/retrieve-passages'),
    title:
      'given three indexed articles, when the retriever is asked about one of them, then that article comes first and up to topK passages come back with an empty source by default, or with the heading of their section through sourceKeys; with a calibrated minSimilarity, only it passes, and a question the articles cannot answer abstains',
    setup: canonicalize(setup),
    indexing,
    queries,
  }
}
