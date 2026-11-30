// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The grounding guard (ADR 0006, section 8): FR-G1.
import type { AgentEvent, AssistantMessage, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import {
  fakeModel,
  fixedClock,
  hashEmbedder,
  memoryVectorPort,
  sequentialIds,
} from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import {
  groundedCitations,
  indexDocuments,
  type RetrievalInput,
  retrievalTool,
  retriever,
} from '../../src/index.ts'
import { collect, textTurn } from '../support/doubles.ts'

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

/** The application's accessor: citations are data in the `answer` tool calls of a reply. */
const cited = (reply: AssistantMessage): readonly string[] =>
  reply.content.flatMap((part) =>
    part.type === 'tool-call' && part.name === 'answer' ? citationsOf(part.input) : [],
  )

/** A reply whose tool calls are `[callId, name, input]`. */
function callTurn(...calls: readonly (readonly [string, string, unknown])[]): ModelStreamPart[] {
  return [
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
}

const search = (callId: string) => [callId, 'search', { query: 'tides moon' }] as const
const answer = (callId: string, ...citations: string[]) =>
  [callId, 'answer', { text: 'The Moon drives the tides.', citations }] as const

/** The retrieval tool as a result size cap would leave it: the passages hidden in a preview. */
function truncating(tool: Tool<RetrievalInput>): Tool<RetrievalInput> {
  return {
    ...tool,
    async execute(input, ctx) {
      const json = JSON.stringify(await tool.execute(input, ctx))
      return { truncated: true, originalBytes: json.length, preview: json.slice(0, 80) }
    },
  }
}

const guides = (events: readonly AgentEvent[]) =>
  events.flatMap((event) =>
    event.type === 'decision' && event.decision.kind === 'guide' ? [event.decision.feedback] : [],
  )
const decisions = (events: readonly AgentEvent[]) =>
  events.filter((event) => event.type === 'decision')
const ran = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'tool.call' ? [event.call.callId] : []))
const stopReason = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'run.finished' ? [event.stopReason] : []))

describe('groundedCitations', () => {
  it('FR-G1: given an agent with retrievalTool and groundedCitations({ cited }), scripted replies that cite a passage retrieved in an earlier step, a guessed draft id never retrieved, a passage in the same reply as its search, or a passage only from a truncated retrieval result, and a model that always cites an unretrieved id under maxSteps: 3, when the runs execute, then the first is not guided, the next three are guided with feedback naming the ids and the discarded reply tool calls do not run, and the last run ends with max_steps', async () => {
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
    const published = retrievalTool(
      retriever({ embedder, vectors, mandatoryFilter: [{ status: 'published' }], topK: 3 }),
    )
    const answered: string[] = []
    const answerTool: Tool = {
      name: 'answer',
      description: 'Answers with citations.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute(_input, { callId }) {
        answered.push(callId)
        return 'shown'
      },
    }
    const run = (
      script: readonly (readonly ModelStreamPart[])[],
      options: { readonly maxSteps?: number; readonly tool?: Tool<RetrievalInput> } = {},
    ) =>
      collect(
        defineAgent({
          name: 'reader',
          model: fakeModel(script),
          tools: [options.tool ?? published, answerTool],
          middleware: [groundedCitations({ cited })],
          budget: { maxSteps: options.maxSteps ?? 6 },
          clock: fixedClock(0),
          ids: sequentialIds(),
        }).run('What drives the tides?'),
      )

    const grounded = await run([
      callTurn(search('s1')),
      callTurn(answer('a1', 'tides#0')),
      textTurn('Done.'),
    ])
    expect(decisions(grounded)).toEqual([])
    expect(ran(grounded)).toEqual(['s1', 'a1'])
    expect(stopReason(grounded)).toEqual(['end'])

    const guessed = await run([
      callTurn(search('s1')),
      callTurn(answer('a1', 'storms#0', 'tides#0')),
      callTurn(answer('a2', 'tides#0')),
      textTurn('Done.'),
    ])
    const [guessedFeedback = ''] = guides(guessed)
    expect(guides(guessed)).toHaveLength(1)
    expect(guessedFeedback).toContain('storms#0')
    expect(guessedFeedback).not.toContain('tides#0')
    expect(ran(guessed)).toEqual(['s1', 'a2'])

    const sameReply = await run([
      callTurn(search('s1'), answer('a1', 'tides#0')),
      callTurn(search('s2')),
      callTurn(answer('a2', 'tides#0')),
      textTurn('Done.'),
    ])
    expect(guides(sameReply)).toHaveLength(1)
    expect(guides(sameReply)[0]).toContain('tides#0')
    expect(ran(sameReply)).toEqual(['s2', 'a2'])

    const hidden = await run(
      [callTurn(search('s1')), callTurn(answer('a1', 'tides#0')), textTurn('I cannot tell.')],
      { tool: truncating(published) },
    )
    const truncated = hidden.find((event) => event.type === 'tool.result')
    expect(JSON.stringify(truncated)).toContain('tides#0')
    expect(guides(hidden)).toHaveLength(1)
    expect(guides(hidden)[0]).toContain('tides#0')
    expect(ran(hidden)).toEqual(['s1'])

    expect(answered).toEqual(['a1', 'a2', 'a2'])

    const stubborn = await run(
      [
        callTurn(answer('a1', 'storms#0')),
        callTurn(answer('a2', 'storms#0')),
        callTurn(answer('a3', 'storms#0')),
      ],
      { maxSteps: 3 },
    )
    expect(guides(stubborn)).toHaveLength(3)
    expect(ran(stubborn)).toEqual([])
    expect(stopReason(stubborn)).toEqual(['max_steps'])
  })
})
