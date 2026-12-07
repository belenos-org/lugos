// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let the model search your documents itself, through a retrieval tool.
// The guide gives the tool to a help-desk agent (step 3, "The retrieval tool"):
// https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#the-steps
// These tests show what the model may send, what it gets back, and how a failing retrieval
// reaches it as a tool error instead of ending the run.
import type {
  AgentEvent,
  EmbeddingPort,
  Filter,
  ModelStreamPart,
  ToolResult,
  VectorHit,
  VectorPort,
} from '@lugos/core'
import { defineAgent, type Tool } from '@lugos/core'
import {
  indexDocuments,
  type MandatoryFilter,
  type RetrievalInput,
  retrievalTool,
  retriever,
} from '@lugos/rag'
import {
  fakeModel,
  fixedClock,
  hashEmbedder,
  memoryVectorPort,
  sequentialIds,
} from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A model reply that makes one tool call per `[name, input text]`. */
const toolCalls = (...calls: readonly (readonly [string, string])[]): ModelStreamPart[] => [
  ...calls.map(
    ([name, input], index): ModelStreamPart => ({
      type: 'tool-call',
      callId: `call-${index + 1}`,
      name,
      input,
    }),
  ),
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]
const finalText = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 2 },
  },
]

/** The tool results a run emitted, in order. */
async function toolResults(events: AsyncIterable<AgentEvent>): Promise<ToolResult[]> {
  const seen: ToolResult[] = []
  for await (const event of events) if (event.type === 'tool.result') seen.push(event.result)
  return seen
}

/** A vector store adapter that returns `hits` whatever it is asked, and records each filter. */
function storeReturning(hits: readonly VectorHit[]): VectorPort & { filters: Filter[] } {
  const filters: Filter[] = []
  return {
    filters,
    async replaceDocument() {},
    async fingerprint() {
      return undefined
    },
    async deleteDocument() {},
    async query({ filter }) {
      filters.push(filter)
      return hits
    },
  }
}

const embedder = hashEmbedder({ dimensions: 64 })
const twoTenants: VectorHit[] = [
  {
    id: 'a#0',
    documentId: 'a',
    content: 'A.',
    metadata: { tenant: 'a', lang: 'fr' },
    similarity: 0.9,
  },
  {
    id: 'b#0',
    documentId: 'b',
    content: 'B.',
    metadata: { tenant: 'b', lang: 'fr' },
    similarity: 0.8,
  },
]

describe('give the model a search tool', () => {
  it('FR-R2: given a mandatory { status: published } and a model filter { status: draft }, when the retrieval tool runs, then no passage is returned and the result abstains', async () => {
    const vectors = memoryVectorPort()
    await indexDocuments({
      embedder,
      vectors,
      chunking: { size: 200, overlap: 20 },
      documents: [
        {
          documentId: 'tides',
          text: '# Tides\n\nTides follow the Moon and the Sun.',
          metadata: { status: 'published' },
        },
        {
          documentId: 'tides-draft',
          text: '# Tides, revised\n\nTides follow the Moon, the Sun and the wind.',
          metadata: { status: 'draft' },
        },
      ],
    })
    const search = retrievalTool(
      retriever({
        embedder,
        vectors,
        mandatoryFilter: [{ status: 'published' }],
        topK: 5,
        sourceKeys: ['status'],
      }),
    )
    expect(search.name).toBe('search')
    expect(search.effect).toBe('read') // a read tool: approval policies may let it run freely

    // The model asks for drafts in its first tool call, and for anything in its second.
    const askForDrafts: RetrievalInput = { query: 'tides moon', filter: { status: 'draft' } }
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        toolCalls(
          ['search', JSON.stringify(askForDrafts)],
          ['search', JSON.stringify({ query: 'tides moon' })],
        ),
        finalText('Done.'),
      ]),
      tools: [search],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const [drafted, unfiltered] = await toolResults(agent.run('What drives the tides?'))

    expect(drafted?.kind).toBe('value')
    expect(drafted?.output).toEqual({ abstain: true, passages: [] })
    expect(unfiltered?.output).toMatchObject({
      abstain: false,
      passages: [{ id: 'tides#0', documentId: 'tides', source: { status: 'published' } }],
    })
    expectTypeOf(search).toEqualTypeOf<Tool<RetrievalInput, unknown>>()
  })

  it("given one agent whose tool, renamed lookup, computes its mandatory filter from the run's context, when tenant a looks up French passages and then tenant b sends a filter of null, number and boolean values, then the store receives each run's tenant clause then the model's clause, and only the tenant's passages come back", async () => {
    type Tenant = { readonly tenant: string }
    const vectors = storeReturning(twoTenants)
    const byTenant: MandatoryFilter<Tenant> = ({ tenant }) => [{ tenant }]
    const lookup = retrievalTool(
      retriever<Tenant>({ embedder, vectors, mandatoryFilter: byTenant, topK: 5 }),
      { name: 'lookup', description: 'Looks up passages in the help centre.' },
    )
    expect(lookup.name).toBe('lookup')
    expect(lookup.description).toBe('Looks up passages in the help centre.')

    const agent = defineAgent<Tenant>({
      name: 'reader',
      model: fakeModel([
        toolCalls(['lookup', '{"query":"refunds","filter":{"lang":"fr"}}']),
        finalText('Done.'),
        toolCalls(['lookup', '{"query":"refunds","filter":{"lang":null,"stars":5,"public":true}}']),
        finalText('I do not know.'),
      ]),
      tools: [lookup],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    // The application sets the context from its authentication, never from the model.
    const [result] = await toolResults(agent.run('Refunds?', { context: { tenant: 'a' } }))

    expect(result?.kind).toBe('value')
    expect(result?.output).toMatchObject({ abstain: false, passages: [{ id: 'a#0' }] })

    // The same agent serves the next caller: b's run gets b's clause, never a's.
    const [next] = await toolResults(agent.run('Refunds?', { context: { tenant: 'b' } }))
    expect(next?.kind).toBe('value')
    expect(next?.output).toEqual({ abstain: true, passages: [] }) // no b passage has those values
    expect(vectors.filters).toEqual([
      [{ tenant: 'a' }, { lang: 'fr' }],
      [{ tenant: 'b' }, { lang: null, stars: 5, public: true }],
    ])
  })

  it('given a run without a context, a mandatory filter function that returns no clause, an input that is not { query, filter? } of scalar values, or an embedder that fails, when the model searches, then it receives a tool error (tool_failed or input_invalid), nothing is queried and the run goes on', async () => {
    type Tenant = { readonly tenant: string }
    const search = async (
      options: { mandatoryFilter: MandatoryFilter<Tenant>; embedder?: EmbeddingPort },
      input: string,
      context?: Tenant,
    ) => {
      const vectors = storeReturning(twoTenants)
      const tool = retrievalTool(
        retriever<Tenant>({
          embedder: options.embedder ?? embedder,
          vectors,
          mandatoryFilter: options.mandatoryFilter,
          topK: 5,
        }),
      )
      const agent = defineAgent<Tenant>({
        name: 'reader',
        model: fakeModel([toolCalls(['search', input]), finalText('I do not know.')]),
        tools: [tool],
        budget: { maxSteps: 4 },
        clock: fixedClock(0),
        ids: sequentialIds(),
      })
      const run = agent.run('Refunds?', context === undefined ? {} : { context })
      const [result] = await toolResults(run)
      expect((await run.result).stopReason).toBe('end')
      return { kind: result?.kind, output: result?.output, queried: vectors.filters.length }
    }
    const byTenant: MandatoryFilter<Tenant> = ({ tenant }) => [{ tenant }]
    const failed = {
      kind: 'error',
      output: expect.objectContaining({ code: 'tool_failed' }),
      queried: 0,
    }

    // The application forgot the context: the tool fails closed.
    expect(await search({ mandatoryFilter: byTenant }, '{"query":"q"}')).toEqual(failed)
    // A filter function that returns no clause would allow everything: it fails closed too.
    expect(await search({ mandatoryFilter: () => [] }, '{"query":"q"}', { tenant: 'a' })).toEqual(
      failed,
    )
    // The model cannot send operators, nested values, lists or other keys.
    for (const input of [
      '{"filter":{}}',
      '{"query":1}',
      '{"query":"q","extra":true}',
      '{"query":"q","filter":{"tenant":{"$ne":"a"}}}',
      '{"query":"q","filter":["a"]}',
      '"q"',
    ]) {
      expect(await search({ mandatoryFilter: [{ tenant: 'a' }] }, input)).toEqual({
        kind: 'error',
        output: expect.objectContaining({ code: 'input_invalid' }),
        queried: 0,
      })
    }
    // The embedding adapter is down.
    const down: EmbeddingPort = {
      id: 'down',
      embed: async () => {
        throw new Error('the embedding service is unavailable')
      },
    }
    expect(
      await search({ mandatoryFilter: [{ tenant: 'a' }], embedder: down }, '{"query":"q"}'),
    ).toEqual(failed)
  })

  it("given an application that aborts a run while the search tool is embedding the model's query, when the run ends, then the embedding adapter saw the abort on its signal, so it could cancel its request", async () => {
    const stop = new AbortController()
    const seen: boolean[] = []
    // An embedding adapter whose request takes long: the user leaves while it runs.
    const slow: EmbeddingPort = {
      id: 'slow',
      async embed(request) {
        stop.abort(new Error('the user closed the page'))
        seen.push(request.signal.aborted)
        return embedder.embed({ ...request, signal: new AbortController().signal })
      },
    }
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([toolCalls(['search', '{"query":"refunds"}']), finalText('Done.')]),
      tools: [
        retrievalTool(
          retriever({
            embedder: slow,
            vectors: storeReturning(twoTenants),
            mandatoryFilter: [{ tenant: 'a' }],
            topK: 5,
          }),
        ),
      ],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    const result = await agent.run('Refunds?', { signal: stop.signal }).result

    expect(result.stopReason).toBe('aborted')
    expect(seen).toEqual([true])
  })
})
