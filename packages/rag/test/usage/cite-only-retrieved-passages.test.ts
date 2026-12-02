// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make the model cite only passages it actually retrieved in this run.
// The guide adds the grounding guard to a help-desk agent (step 5, "The grounding guard"):
// https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#the-steps
// Here the application's citations are data: the `citations` of an `answer` tool call. The
// guard reads them through `cited`, and guides the model when one was never retrieved.
import type { AgentEvent, AssistantMessage, JsonValue, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent, toolError } from '@lugos/core'
import {
  type GroundedCitationsOptions,
  groundedCitations,
  indexDocuments,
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
import { describe, expect, it } from 'vitest'

/** The ids in an `answer` input `{ citations: [...] }`; anything else cites nothing. */
function citationsOf(input: string): string[] {
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    return []
  }
  if (typeof value !== 'object' || value === null || !('citations' in value)) return []
  const { citations } = value
  return Array.isArray(citations)
    ? citations.filter((id): id is string => typeof id === 'string')
    : []
}

/** The application's accessor: the citations of the `answer` tool calls of a reply. */
const cited = (reply: AssistantMessage): readonly string[] =>
  reply.content.flatMap((part) =>
    part.type === 'tool-call' && part.name === 'answer' ? citationsOf(part.input) : [],
  )

/** A model reply whose tool calls are `[callId, name, input]`. */
const reply = (...calls: readonly (readonly [string, string, unknown])[]): ModelStreamPart[] => [
  ...calls.map(
    ([callId, name, input]): ModelStreamPart => ({
      type: 'tool-call',
      callId,
      name,
      input: JSON.stringify(input),
    }),
  ),
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]
const done: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Done.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 2 },
  },
]
const search = (callId: string) => [callId, 'search', { query: 'tides moon' }] as const
const answer = (callId: string, ...citations: string[]) =>
  [callId, 'answer', { text: 'The Moon drives the tides.', citations }] as const

/** What the application observes of a run: the guidance sent back and the tool calls that ran. */
async function observe(events: AsyncIterable<AgentEvent>) {
  const guidance: string[] = []
  const ran: string[] = []
  const stopReason: string[] = []
  for await (const event of events) {
    if (event.type === 'decision' && event.decision.kind === 'guide') {
      guidance.push(event.decision.feedback)
    }
    if (event.type === 'tool.call') ran.push(event.call.callId)
    if (event.type === 'run.finished') stopReason.push(event.stopReason)
  }
  return { guidance, ran, stopReason }
}

/** Two articles, one published and one draft, and a search tool over published ones only. */
async function publishedSearch(): Promise<Tool<RetrievalInput>> {
  const embedder = hashEmbedder({ dimensions: 64 })
  const vectors = memoryVectorPort()
  await indexDocuments({
    embedder,
    vectors,
    chunking: { size: 200, overlap: 20 },
    documents: [
      {
        documentId: 'tides',
        text: '# Tides\n\nTides follow the Moon.',
        metadata: { status: 'published' },
      },
      {
        documentId: 'storms',
        text: '# Storms\n\nA draft about storms.',
        metadata: { status: 'draft' },
      },
    ],
  })
  return retrievalTool(
    retriever({ embedder, vectors, mandatoryFilter: [{ status: 'published' }], topK: 3 }),
  )
}

/** The `answer` tool: it shows the answer to the user. */
const answerTool = (shown: string[]): Tool => ({
  name: 'answer',
  description: 'Answers the user, citing passage ids.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute(_input, { callId }) {
    shown.push(callId)
    return 'shown'
  },
})

describe('cite only retrieved passages', () => {
  it('FR-G1: given an agent with retrievalTool and groundedCitations({ cited }), scripted replies that cite a passage retrieved in an earlier step, a guessed draft id never retrieved, a passage in the same reply as its search, or a passage only from a truncated retrieval result, and a model that always cites an unretrieved id under maxSteps: 3, when the runs execute, then the first is not guided, the next three are guided with feedback naming the ids and the discarded reply tool calls do not run, and the last run ends with max_steps', async () => {
    const published = await publishedSearch()
    // The retrieval tool as a result size cap would leave it: the passages hidden in a preview.
    const truncated: Tool<RetrievalInput> = {
      ...published,
      async execute(input, ctx) {
        const json = JSON.stringify(await published.execute(input, ctx))
        return { truncated: true, originalBytes: json.length, preview: json.slice(0, 80) }
      },
    }
    const shown: string[] = []
    const run = (
      script: readonly (readonly ModelStreamPart[])[],
      options: { readonly maxSteps?: number; readonly tool?: Tool<RetrievalInput> } = {},
    ) =>
      observe(
        defineAgent({
          name: 'reader',
          model: fakeModel(script),
          tools: [options.tool ?? published, answerTool(shown)],
          middleware: [groundedCitations({ cited })],
          budget: { maxSteps: options.maxSteps ?? 6 },
          clock: fixedClock(0),
          ids: sequentialIds(),
        }).run('What drives the tides?'),
      )

    // Search first, then cite what came back: nothing to say.
    const grounded = await run([reply(search('s1')), reply(answer('a1', 'tides#0')), done])
    expect(grounded).toEqual({ guidance: [], ran: ['s1', 'a1'], stopReason: ['end'] })

    // A guessed id: the reply is discarded, its answer is not shown, and the model tries again.
    const guessed = await run([
      reply(search('s1')),
      reply(answer('a1', 'storms#0', 'tides#0')),
      reply(answer('a2', 'tides#0')),
      done,
    ])
    expect(guessed.guidance).toHaveLength(1)
    expect(guessed.guidance[0]).toContain('"storms#0"') // the default guidance quotes each id
    expect(guessed.guidance[0]).not.toContain('tides#0')
    expect(guessed.ran).toEqual(['s1', 'a2'])

    // A citation in the same reply as its search is not grounded yet.
    const sameReply = await run([
      reply(search('s1'), answer('a1', 'tides#0')),
      reply(search('s2')),
      reply(answer('a2', 'tides#0')),
      done,
    ])
    expect(sameReply.guidance).toHaveLength(1)
    expect(sameReply.guidance[0]).toContain('tides#0')
    expect(sameReply.ran).toEqual(['s2', 'a2'])

    // A truncated result hides its passages from the model, so it grounds nothing.
    const hidden = await run([reply(search('s1')), reply(answer('a1', 'tides#0')), done], {
      tool: truncated,
    })
    expect(hidden.guidance).toHaveLength(1)
    expect(hidden.guidance[0]).toContain('tides#0')
    expect(hidden.ran).toEqual(['s1'])

    expect(shown).toEqual(['a1', 'a2', 'a2'])

    // A model that keeps citing an unretrieved id runs out of steps.
    const stubborn = await run(
      [
        reply(answer('a1', 'storms#0')),
        reply(answer('a2', 'storms#0')),
        reply(answer('a3', 'storms#0')),
      ],
      { maxSteps: 3 },
    )
    expect(stubborn).toEqual({
      guidance: [expect.any(String), expect.any(String), expect.any(String)],
      ran: [],
      stopReason: ['max_steps'],
    })
  })

  it("given a retrieval tool renamed lookup and the application's own feedback, when a reply cites retrieved and unretrieved ids, some twice, then the feedback receives each unretrieved id once, in citation order, and its text is sent to the model", async () => {
    const lookup: Tool<RetrievalInput> = { ...(await publishedSearch()), name: 'lookup' }
    const options: GroundedCitationsOptions = {
      cited,
      tool: 'lookup',
      feedback: (ids) => `Cite only passages from lookup. Not retrieved: ${ids.join(' ')}`,
    }
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        reply(['l1', 'lookup', { query: 'tides moon' }]),
        reply(answer('a1', 'storms#1', 'tides#0', 'storms#0', 'storms#1')),
        reply(answer('a2', 'tides#0')),
        done,
      ]),
      tools: [lookup, answerTool([])],
      middleware: [groundedCitations(options)],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    expect(await observe(agent.run('What drives the tides?'))).toEqual({
      guidance: ['Cite only passages from lookup. Not retrieved: storms#1 storms#0'],
      ran: ['l1', 'a2'],
      stopReason: ['end'],
    })
  })

  it('given a passage id that another tool returned in the citation shape, when a reply cites it, then it is not grounded: only results of the retrieval tool ground a citation', async () => {
    const published = await publishedSearch()
    // A tool of the application whose result happens to have the citation shape.
    const notes: Tool = {
      name: 'notes',
      description: 'Reads the user notes.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => ({
        abstain: false,
        passages: [
          { id: 'storms#0', documentId: 'storms', content: 'Draft.', similarity: 1, source: {} },
        ],
      }),
    }
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        reply(['n1', 'notes', {}], search('s1')),
        reply(answer('a1', 'storms#0')),
        reply(answer('a2')),
        done,
      ]),
      tools: [published, notes, answerTool([])],
      middleware: [groundedCitations({ cited })],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    const { guidance, ran } = await observe(agent.run('What drives the tides?'))
    expect(guidance).toHaveLength(1)
    expect(guidance[0]).toContain('"storms#0"')
    expect(ran).toEqual(['n1', 's1', 'a2'])
  })

  it('given a search that needs approval and a reviewer who edits its query, when the reply cites a passage of the edited search, then the citation is grounded', async () => {
    const reviewed: Tool<RetrievalInput> = { ...(await publishedSearch()), needsApproval: true }
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        reply(['s1', 'search', { query: 'storms' }]),
        reply(answer('a1', 'tides#0')),
        done,
      ]),
      tools: [reviewed, answerTool([])],
      middleware: [groundedCitations({ cited })],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    const paused = await agent.run('What drives the tides?').result
    expect(paused.stopReason).toBe('interrupted')
    if (paused.state === undefined) throw new Error('an interrupted run carries its state')
    // The reviewer approves the search with another query: the model receives
    // { editedInput, output }, and the guard reads the passages of `output`.
    const approvals = Object.fromEntries(
      paused.state.approvals.map((request) => [
        request.requestId,
        { answer: 'approved' as const, input: { query: 'tides moon' } },
      ]),
    )
    const resumed = await observe(agent.run(undefined, { resume: paused.state, approvals }))

    // The search's tool.call event came before the pause; the answer is shown, not guided.
    expect(resumed).toEqual({ guidance: [], ran: ['a1'], stopReason: ['end'] })
  })

  it('given one agent with the guard that serves two runs, when the second run cites a passage that only the first run retrieved, then the second run is guided: only passages retrieved in this run ground a citation', async () => {
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        // First run: search, then cite.
        reply(search('s1')),
        reply(answer('a1', 'tides#0')),
        done,
        // Second run: cite at once, then search and cite again.
        reply(answer('a2', 'tides#0')),
        reply(search('s2')),
        reply(answer('a3', 'tides#0')),
        done,
      ]),
      tools: [await publishedSearch(), answerTool([])],
      middleware: [groundedCitations({ cited })],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    const first = await observe(agent.run('What drives the tides?'))
    const second = await observe(agent.run('And what drives them again?'))

    expect(first).toEqual({ guidance: [], ran: ['s1', 'a1'], stopReason: ['end'] })
    expect(second.guidance).toHaveLength(1)
    expect(second.guidance[0]).toContain('"tides#0"')
    expect(second.ran).toEqual(['s2', 'a3'])
  })

  it('given a search tool of the application whose results lack the citation shape { abstain, passages: [{ id }] } or are errors, when a reply cites ids those results mention, then the guard grounds none of them and guides the model', async () => {
    const shown = { abstain: false, passages: [{ id: 'a#0' }] }
    const outputs: JsonValue[] = [
      { truncated: true, originalBytes: 900, preview: JSON.stringify(shown) },
      { passages: [{ id: 'b#0' }] }, // no abstain
      { abstain: false, passages: 'c#0' },
      { abstain: false, passages: [{ id: 7 }, 'd#0', null] },
      { editedInput: 'x', output: null },
      'Search again for e#0.',
    ]
    // The guard reads any tool named `search`, not only retrievalTool.
    const ownSearch: Tool<{ readonly n: number }> = {
      name: 'search',
      description: 'Searches the archive.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: ({ n }) =>
        n < outputs.length ? (outputs[n] ?? null) : toolError('tool_failed', 'f#0 is gone'),
    }
    const ids = ['a#0', 'b#0', 'c#0', 'd#0', 'e#0', 'f#0']
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        reply(...ids.map((_, n) => [`s${n}`, 'search', { n }] as const)),
        reply(answer('a1', ...ids)),
        reply(answer('a2')),
        done,
      ]),
      tools: [ownSearch, answerTool([])],
      middleware: [groundedCitations({ cited })],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    const { guidance, ran, stopReason } = await observe(agent.run('Anything?'))

    expect(guidance).toHaveLength(1)
    for (const id of ids) expect(guidance[0]).toContain(JSON.stringify(id))
    expect(ran).toEqual([...ids.map((_, n) => `s${n}`), 'a2'])
    expect(stopReason).toEqual(['end'])
  })
})
