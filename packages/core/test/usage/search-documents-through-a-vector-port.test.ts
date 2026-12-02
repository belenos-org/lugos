// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: give an agent a search tool over the application's documents, through the two retrieval
// ports the core defines: an EmbeddingPort turns text into vectors and a VectorPort stores and
// queries them, keeping only hits whose metadata matches a Filter (matchesFilter is the one rule).
// Both adapters are written here in memory; @lugos/rag builds retrieval on the same ports.
// Guide: packages/core/README.md, API surface, `VectorPort` and `matchesFilter`.

import {
  defineAgent,
  type EmbeddingPort,
  type EmbeddingRequest,
  type EmbeddingResponse,
  type Filter,
  type FilterClause,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  matchesFilter,
  type Tool,
  type VectorHit,
  type VectorPort,
  type VectorRecord,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

/** A toy embedder: letter counts, enough to rank documents that share words with a query. */
const letters: EmbeddingPort = {
  id: 'toy:letters',
  async embed(request: EmbeddingRequest): Promise<EmbeddingResponse> {
    const vector = (text: string) =>
      Array.from(
        { length: 26 },
        (_, at) => [...text.toLowerCase()].filter((c) => c.charCodeAt(0) - 97 === at).length,
      )
    return {
      embeddings: request.values.map(vector),
      usage: { inputTokens: request.values.join('').length },
    }
  },
}

const cosine = (a: readonly number[], b: readonly number[]) => {
  const dot = a.reduce((sum, x, at) => sum + x * (b[at] ?? 0), 0)
  const norm = (v: readonly number[]) => Math.sqrt(v.reduce((sum, x) => sum + x * x, 0))
  return dot / (norm(a) * norm(b) || 1)
}

/** An in-memory vector store; a real adapter would be a database. */
function memoryVectors(): VectorPort {
  const documents = new Map<string, { fingerprint: string; chunks: readonly VectorRecord[] }>()
  return {
    async replaceDocument({ documentId, fingerprint, chunks }) {
      documents.set(documentId, { fingerprint, chunks })
    },
    async fingerprint(documentId) {
      return documents.get(documentId)?.fingerprint
    },
    async deleteDocument(documentId) {
      documents.delete(documentId)
    },
    async query({ vector, topK, filter }) {
      const hits: VectorHit[] = [...documents.values()]
        .flatMap((document) => document.chunks)
        .filter((chunk) => matchesFilter(chunk.metadata, filter))
        .map(({ vector: stored, ...chunk }) => ({ ...chunk, similarity: cosine(vector, stored) }))
      return hits.sort((a, b) => b.similarity - a.similarity).slice(0, topK)
    },
  }
}

async function index(
  vectors: VectorPort,
  documentId: string,
  tenant: string,
  texts: readonly string[],
) {
  const { embeddings } = await letters.embed({
    values: texts,
    signal: new AbortController().signal,
  })
  const chunks: VectorRecord[] = texts.map((content, at) => ({
    id: `${documentId}#${at}`,
    documentId,
    content,
    metadata: { tenant, public: tenant === 'acme' },
    vector: embeddings[at] ?? [],
  }))
  await vectors.replaceDocument({ documentId, fingerprint: `v1:${texts.length}`, chunks })
}

describe('search documents through a vector port', () => {
  it("given documents of two tenants and a search tool filtered by the caller's tenant, when the model searches, then it only sees that tenant's passages", async () => {
    const vectors = memoryVectors()
    await index(vectors, 'acme-faq', 'acme', [
      'Refunds take five days.',
      'Shipping is free above 50 EUR.',
    ])
    await index(vectors, 'globex-faq', 'globex', ['Refunds are not possible.'])
    expect(await vectors.fingerprint('acme-faq')).toBe('v1:2')

    type Caller = { readonly tenant: string }
    const search: Tool<unknown, Caller> = {
      name: 'search',
      description: 'Search the help center.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      effect: 'read',
      async execute(input, ctx) {
        const query =
          typeof input === 'object' && input !== null && 'query' in input ? String(input.query) : ''
        const { embeddings } = await letters.embed({ values: [query], signal: ctx.signal })
        // The filter comes from the application's context, never from the model.
        const filter: Filter = [{ tenant: ctx.context.tenant }]
        const hits = await vectors.query({ vector: embeddings[0] ?? [], topK: 2, filter })
        return hits.map((hit) => ({ passage: hit.content, document: hit.documentId }))
      },
    }
    const requests: ModelRequest[] = []
    const turns: ModelStreamPart[][] = [
      [
        { type: 'tool-call', callId: 's1', name: 'search', input: '{"query":"refunds"}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
      [
        { type: 'text-delta', delta: 'Refunds take five days.' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
    ]
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream(request) {
        requests.push(request)
        yield* turns[requests.length - 1] ?? []
      },
    }
    const agent = defineAgent<Caller>({
      name: 'help',
      model,
      tools: [search],
      budget: { maxSteps: 2 },
    })

    await agent.run('How long do refunds take?', { context: { tenant: 'acme' } }).result

    const sent = JSON.stringify(requests[1]?.messages.at(-1))
    expect(sent).toContain('Refunds take five days.')
    expect(sent).not.toContain('globex')

    await vectors.deleteDocument('acme-faq')
    expect(await vectors.fingerprint('acme-faq')).toBeUndefined()
  })

  it('given metadata and filters, when matchesFilter checks them, then every clause must hold, each key needs an own, strictly equal value, a missing key never matches, and an empty filter holds', () => {
    const tenant: FilterClause = { tenant: 'acme' }
    const published: FilterClause = { public: true }
    const metadata = { tenant: 'acme', public: true, year: 2026 }

    expect(matchesFilter(metadata, [tenant, published])).toBe(true)
    expect(matchesFilter(metadata, [tenant, { public: false }])).toBe(false)
    expect(matchesFilter(metadata, [{ year: '2026' }])).toBe(false)
    // A missing key is not null: failing closed keeps unlabelled documents out.
    expect(matchesFilter({ tenant: 'acme' }, [{ archived: null }])).toBe(false)
    expect(matchesFilter({ archived: null }, [{ archived: null }])).toBe(true)
    // Only the metadata's own keys count, never inherited ones.
    expect(matchesFilter(Object.create({ tenant: 'acme' }), [tenant])).toBe(false)
    // An empty filter or clause holds: refusing it is the caller's check.
    expect(matchesFilter(metadata, [])).toBe(true)
    expect(matchesFilter(metadata, [{}])).toBe(true)
  })
})
