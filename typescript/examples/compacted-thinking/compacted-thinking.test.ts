// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX32 (plan.md, M13; ADR 0016, section 13): a transcript of five tool steps whose assistant
// messages carry Messages API thinking blocks, compacted with keepSteps 2, then sent through the
// Messages model. The cassette is written by this file's own fixture code into a temporary folder
// before the model call, never by hand; no provider is called. This checks the adapter's mapping
// offline, not that the provider accepts the request.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compaction } from '@lugos/context'
import type { Message, ModelStreamPart, PrepareContext, ToolSpec } from '@lugos/core'
import { httpProvider } from '@lugos/provider-http'
import { type Cassette, recordReplay } from '@lugos/testing'
import { afterAll, describe, expect, it } from 'vitest'

const SUMMARY = 'The user plans a trip to Lyon; steps 1 to 3 found the trains and a hotel.'
const search: ToolSpec = {
  name: 'search',
  description: 'Searches the travel catalogue.',
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
}

/** Step `n`: a thinking block, as the Messages model returns it as provider data, then a tool call. */
function toolStep(n: number): Message[] {
  return [
    {
      role: 'assistant',
      content: [
        {
          type: 'provider-data',
          source: 'messages/travel',
          data: {
            item: {
              type: 'thinking',
              thinking: `Step ${n} needs a search.`,
              signature: `sig-${n}`,
            },
            text: false,
            calls: 0,
          },
        },
        { type: 'tool-call', callId: `toolu_${n}`, name: 'search', input: `{"q":"step ${n}"}` },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          callId: `toolu_${n}`,
          name: 'search',
          kind: 'value',
          output: `result ${n}`,
        },
      ],
    },
  ]
}

const transcript: Message[] = [
  { role: 'system', content: 'Plan the trip.' },
  { role: 'user', content: [{ type: 'text', text: 'Plan my trip to Lyon.' }] },
  ...[1, 2, 3, 4, 5].flatMap(toolStep),
]

/** The request the fixture expects, in the Messages wire format, written here by hand. */
const toolTurn = (n: number) => [
  {
    role: 'assistant',
    content: [{ type: 'tool_use', id: `toolu_${n}`, name: 'search', input: { q: `step ${n}` } }],
  },
  {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: `result ${n}` }],
  },
]
const expectedBody = {
  model: 'travel-model',
  system: [{ type: 'text', text: 'Plan the trip.' }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: SUMMARY }] },
    ...toolTurn(4),
    ...toolTurn(5),
  ],
  tools: [{ name: 'search', description: search.description, input_schema: search.inputSchema }],
  tool_choice: { type: 'auto' },
  max_tokens: 256,
  stream: true,
}
const event = (data: object) =>
  `event: ${'type' in data ? String(data.type) : 'message'}\ndata: ${JSON.stringify(data)}\n\n`
const reply = [
  event({
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'travel-model',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  }),
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
  event({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Take the 9:04 train.' },
  }),
  event({ type: 'content_block_stop', index: 0 }),
  event({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 6 },
  }),
  event({ type: 'message_stop' }),
].join('')
const cassette: Cassette = {
  request: {
    method: 'POST',
    url: 'https://api.example.invalid/v1/messages',
    headers: {},
    body: JSON.stringify(expectedBody),
  },
  response: {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    body: reply,
  },
}

const folder = await mkdtemp(join(tmpdir(), 'lugos-compacted-thinking-'))
afterAll(() => rm(folder, { recursive: true, force: true }))

describe('a compacted thinking transcript through the Messages model', () => {
  it('FR-CTX32: given a Messages-format transcript of five tool steps whose assistant messages carry thinking blocks, compacted with keepSteps 2, and the Messages model over a cassette written by the fixture code, when the model call is made, then the body’s first message is the user summary, no thinking block follows it, each tool_use is immediately followed by its tool_result, and the cassette’s reply is read', async () => {
    await writeFile(join(folder, '001-post-v1-messages.json'), JSON.stringify(cassette, null, 2))
    const replay = recordReplay({ dir: folder, mode: 'replay' })
    const bodies: string[] = []
    const provider = httpProvider({
      name: 'travel',
      baseURL: 'https://api.example.invalid/v1',
      maxRetries: 0,
      fetch: (input, init) => {
        bodies.push(typeof init?.body === 'string' ? init.body : '')
        return replay(input, init)
      },
    })
    const model = provider.messages('travel-model', { maxTokens: 256 })

    const summarized: (readonly Message[])[] = []
    const compact = compaction({
      trigger: () => true,
      summarize: async (head) => {
        summarized.push(head)
        return { text: SUMMARY }
      },
      keepSteps: 2,
      chunkSteps: 1,
      memo: new Map(),
    })
    const signal = new AbortController().signal
    const ctx: PrepareContext = {
      runId: 'trip-1',
      step: 6,
      messages: transcript,
      usage: { inputTokens: 0, outputTokens: 0 },
      context: undefined,
      signal,
    }
    const prepared = await compact.prepareModel?.(ctx, { messages: transcript, tools: [search] })
    if (prepared === undefined) throw new Error('compaction has no prepareModel hook')

    const parts: ModelStreamPart[] = []
    for await (const part of model.stream({
      ...prepared,
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      signal,
    })) {
      parts.push(part)
    }

    type Block = { type: string; id?: string; tool_use_id?: string }
    const sent: { messages: { role: string; content: Block[] }[] } = JSON.parse(bodies[0] ?? '{}')
    expect(sent.messages[0]).toEqual({ role: 'user', content: [{ type: 'text', text: SUMMARY }] })
    expect(JSON.stringify(sent.messages)).not.toContain('thinking')
    for (const [index, message] of sent.messages.entries()) {
      const uses = message.content.filter((block) => block.type === 'tool_use')
      if (uses.length === 0) continue
      const next = sent.messages[index + 1]?.content ?? []
      expect(next.map((block) => block.tool_use_id)).toEqual(uses.map((block) => block.id))
    }
    // The summarizer received the head: the run's input and steps 1 to 3.
    expect(summarized[0]).toEqual(transcript.slice(1, 8))
    expect(parts.flatMap((part) => (part.type === 'text-delta' ? [part.delta] : []))).toEqual([
      'Take the 9:04 train.',
    ])
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } })
  })
})
