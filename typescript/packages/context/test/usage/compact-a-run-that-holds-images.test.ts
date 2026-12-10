// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: compact a run whose input holds an image. The trigger's `requestBytes` counts each image
// or file part as `mediaTokens`, as the run's budget does, not as its base64 size: give compaction
// the agent's own `budget.mediaTokens`. Your summarizer receives the head with its images, which
// survive only through the text it writes.
// Guide: docs/guides/context.md, "The steps".
import { compaction } from '@lugos/context'
import { defineAgent, type ImagePart, type Message, type ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const search = (n: number): ModelStreamPart[] => [
  { type: 'tool-call', callId: `c${n}`, name: 'search', input: JSON.stringify({ page: n }) },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const done: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'The chart shows growth.' },
  { type: 'finish', finishReason: { unified: 'stop' } },
]
// A scanned chart, inline: 40,000 base64 characters.
const chart: ImagePart = { type: 'image', mediaType: 'image/png', data: 'AAAA'.repeat(10_000) }

describe('compact a run that holds images', () => {
  it("given a run whose input holds a large image, a budget whose mediaTokens is 1,000 and a compaction given the same mediaTokens, when the run is made, then the trigger's requestBytes counts the image as 1,000, far below its base64 size, and the summarizer receives the head with the image", async () => {
    const mediaTokens = 1_000 // the same estimate as the budget's, so both count alike
    const sizes: number[] = []
    const heads: (readonly Message[])[] = []
    const agent = defineAgent({
      name: 'analyst',
      instructions: 'Describe the chart.',
      model: fakeModel([search(1), search(2), done]),
      tools: [
        {
          name: 'search',
          description: 'Searches one page.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: (input) => `page ${JSON.stringify(input)}`,
        },
      ],
      budget: { maxSteps: 4, maxInputTokens: 20_000, mediaTokens },
      middleware: [
        compaction({
          trigger: ({ requestBytes }) => {
            sizes.push(requestBytes)
            return requestBytes > 1_000
          },
          // Your summarizer: describe the images in the text, or they are gone from the request.
          summarize: async (head) => {
            heads.push(head)
            return { text: 'The user sent a chart of sales by month.' }
          },
          keepSteps: 1,
          chunkSteps: 1,
          memo: new Map(),
          mediaTokens,
        }),
      ],
    })

    const result = await agent.run([{ type: 'text', text: 'What does it show?' }, chart]).result

    expect(result.stopReason).toBe('end')
    expect(sizes[0]).toBeGreaterThan(mediaTokens)
    expect(sizes[0]).toBeLessThan(mediaTokens + 1_000)
    expect(heads[0]?.[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'What does it show?' }, chart],
    })
  })
})
