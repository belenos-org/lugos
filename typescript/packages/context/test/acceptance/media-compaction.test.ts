// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED12 (plan.md, M20; ADR 0025 §7 and §9), compaction: the trigger's `requestBytes` counts a
// media part as the core's input bound does, `mediaTokens` instead of its base64 `data`, and the
// summarizer receives the head with its media parts.
import {
  defineAgent,
  MEDIA_TOKENS,
  type Message,
  type ModelStreamPart,
  type RunInput,
  type Tool,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { compaction } from '../../src/index.ts'

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks up a record.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: (input) => `record ${JSON.stringify(input)}`,
}
const step = (n: number): ModelStreamPart[] => [
  { type: 'tool-call', callId: `c${n}`, name: 'lookup', input: JSON.stringify({ n }) },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const answer: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Found it.' },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** 30,000 base64 characters: far more than the bound of a media part. */
const DATA = 'AAAA'.repeat(7_500)
const INPUT: RunInput = [
  { type: 'text', text: 'Find the record in this scan.' },
  { type: 'image', mediaType: 'image/png', data: DATA },
  { type: 'file', mediaType: 'application/pdf', url: 'https://files.example.test/order.pdf' },
]

/** The bound of ADR 0025 §9 for messages and tools: JSON bytes without `data`, plus media. */
function bound(messages: readonly Message[], tools: unknown, mediaTokens: number): number {
  let media = 0
  const text = JSON.stringify({ messages, tools }, (key, value) => {
    if (key === 'data') {
      media += 1
      return undefined
    }
    if (key === 'url') media += 1
    return value
  })
  return new TextEncoder().encode(text).length + media * mediaTokens
}

async function compacted(mediaTokens?: number) {
  const views: { messages: readonly Message[]; requestBytes: number }[] = []
  const heads: (readonly Message[])[] = []
  const model = fakeModel([step(1), step(2), step(3), answer])
  const agent = defineAgent({
    name: 'researcher',
    instructions: 'Find the record.',
    model,
    tools: [lookup],
    budget: { maxSteps: 4 },
    middleware: [
      compaction({
        trigger: ({ messages, requestBytes }) => {
          views.push({ messages, requestBytes })
          return true
        },
        summarize: async (head) => {
          heads.push(head)
          return { text: `summary ${heads.length}` }
        },
        keepSteps: 1,
        chunkSteps: 1,
        memo: new Map(),
        ...(mediaTokens !== undefined && { mediaTokens }),
      }),
    ],
  })
  const result = await agent.run(INPUT).result
  return { views, heads, tools: model.requests[0]?.tools, result }
}

describe('compaction of media messages', () => {
  it("FR-MED12: given a compaction whose head holds an image and a PDF by URL, with the default mediaTokens and then 500, when a run is compacted, then summarize receives the head with its media parts, and the trigger's requestBytes counts each media part as mediaTokens (default MEDIA_TOKENS) plus the JSON bytes without its data, a URL part's own bytes counting, never the base64 length", async () => {
    const byDefault = await compacted()
    expect(byDefault.result.stopReason).toBe('end')
    expect(byDefault.heads[0]?.[0]).toEqual({ role: 'user', content: INPUT })
    expect(byDefault.views.length).toBeGreaterThan(1)
    for (const { messages, requestBytes } of byDefault.views) {
      expect(requestBytes).toBe(bound(messages, byDefault.tools, MEDIA_TOKENS))
      expect(requestBytes).toBeLessThan(DATA.length)
    }

    const small = await compacted(500)
    const [first] = small.views
    expect(first?.requestBytes).toBe(bound(first?.messages ?? [], small.tools, 500))
    expect((byDefault.views[0]?.requestBytes ?? 0) - (first?.requestBytes ?? 0)).toBe(
      2 * (MEDIA_TOKENS - 500),
    )
  })
})
