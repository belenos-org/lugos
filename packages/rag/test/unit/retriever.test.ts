// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The retriever's configuration checks, a mandatory filter from the run's context, and the
// retrieval tool's input validation and fail-closed tool errors.
import type { EmbeddingPort, Filter, ToolResult, VectorHit } from '@lugos/core'
import { defineAgent, LugosConfigError, LugosError } from '@lugos/core'
import { fakeModel, fixedClock, hashEmbedder, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type MandatoryFilter, retrievalTool, retriever } from '../../src/index.ts'
import { collect, filterIgnoringVectors, results, textTurn, toolTurn } from '../support/doubles.ts'

const embedder = hashEmbedder({ dimensions: 8 })
const hits: VectorHit[] = [
  { id: 'a#0', documentId: 'a', content: 'A', metadata: { tenant: 'a' }, similarity: 0.9 },
  { id: 'b#0', documentId: 'b', content: 'B', metadata: { tenant: 'b' }, similarity: 0.8 },
]
type Tenant = { readonly tenant: string }

/** Runs one call of the retrieval tool with `input`, in an agent whose context is `context`. */
async function callTool(
  mandatoryFilter: MandatoryFilter<Tenant>,
  input: string,
  context?: Tenant,
): Promise<{ result: ToolResult | undefined; filters: Filter[] }> {
  const vectors = filterIgnoringVectors(hits)
  const search = retrievalTool(retriever({ embedder, vectors, mandatoryFilter, topK: 5 }), {
    name: 'lookup',
    description: 'Looks up passages.',
  })
  const agent = defineAgent<Tenant>({
    name: 'reader',
    model: fakeModel([toolTurn(['lookup', input]), textTurn('Done.')]),
    tools: [search],
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds(),
  })
  const [result] = results(
    await collect(agent.run('Go.', context === undefined ? {} : { context })),
  )
  return { result, filters: vectors.filters }
}

const byTenant = ({ tenant }: Tenant): Filter => [{ tenant }]

describe('retriever', () => {
  it('throws LugosConfigError for a topK that is not a positive integer or a minSimilarity that is not finite', () => {
    const vectors = filterIgnoringVectors(hits)
    const base = { embedder, vectors, mandatoryFilter: [{ tenant: 'a' }] }
    for (const topK of [0, 1.5, Number.NaN]) {
      expect(() => retriever({ ...base, topK })).toThrow(LugosConfigError)
    }
    expect(() => retriever({ ...base, topK: 1, minSimilarity: Number.NaN })).toThrow(
      LugosConfigError,
    )
  })

  it('takes the mandatory filter from the context and rejects without context or with an empty filter', async () => {
    const vectors = filterIgnoringVectors(hits)
    const search = retriever<Tenant>({ embedder, vectors, mandatoryFilter: byTenant, topK: 5 })
    const retrieval = await search.retrieve('q', { context: { tenant: 'b' } })
    expect(retrieval.passages.map((passage) => passage.id)).toEqual(['b#0'])
    await expect(search.retrieve('q')).rejects.toThrow(LugosConfigError)
    const empty = retriever<Tenant>({ embedder, vectors, mandatoryFilter: () => [], topK: 5 })
    await expect(empty.retrieve('q', { context: { tenant: 'a' } })).rejects.toThrow(
      LugosConfigError,
    )
  })

  it('rejects with LugosError embedding_invalid when the embedder returns no embedding', async () => {
    const silent: EmbeddingPort = { id: 'silent', embed: async () => ({ embeddings: [] }) }
    const search = retriever({
      embedder: silent,
      vectors: filterIgnoringVectors(hits),
      mandatoryFilter: [{ tenant: 'a' }],
      topK: 1,
    })
    await expect(search.retrieve('q')).rejects.toThrow(LugosError)
    await expect(search.retrieve('q')).rejects.toMatchObject({ code: 'embedding_invalid' })
  })
})

describe('retrievalTool', () => {
  it('uses the run context for the mandatory filter and adds the model clause after it', async () => {
    const { result, filters } = await callTool(byTenant, '{"query":"q","filter":{"lang":"fr"}}', {
      tenant: 'a',
    })
    expect(result?.kind).toBe('value')
    expect(filters).toEqual([[{ tenant: 'a' }, { lang: 'fr' }]])
  })

  it('fails closed with tool_failed when the context function returns an empty filter or no context is given', async () => {
    for (const [filter, context] of [
      [() => [], { tenant: 'a' }],
      [byTenant, undefined],
    ] as const) {
      const { result, filters } = await callTool(filter, '{"query":"q"}', context)
      expect(result?.kind).toBe('error')
      expect(result?.output).toMatchObject({ code: 'tool_failed' })
      expect(filters).toEqual([])
    }
  })

  it('refuses an input that is not { query, filter? } of scalar values with input_invalid', async () => {
    for (const input of [
      '{"filter":{}}',
      '{"query":1}',
      '{"query":"q","extra":true}',
      '{"query":"q","filter":{"tenant":{"$ne":"a"}}}',
      '{"query":"q","filter":["a"]}',
      '"q"',
    ]) {
      const { result, filters } = await callTool([{ tenant: 'a' }], input)
      expect(result?.output).toMatchObject({ code: 'input_invalid' })
      expect(filters).toEqual([])
    }
  })

  it('lets an adapter failure become a tool_failed error result', async () => {
    const broken: EmbeddingPort = {
      id: 'broken',
      embed: async () => {
        throw new Error('down')
      },
    }
    const search = retrievalTool(
      retriever({
        embedder: broken,
        vectors: filterIgnoringVectors(hits),
        mandatoryFilter: [{ tenant: 'a' }],
        topK: 1,
      }),
    )
    expect(search.name).toBe('search')
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([toolTurn(['search', '{"query":"q"}']), textTurn('Done.')]),
      tools: [search],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const [result] = results(await collect(agent.run('Go.')))
    expect(result?.output).toMatchObject({ code: 'tool_failed' })
  })
})
