// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep a long run inside the model's context window by replacing its oldest steps with a
// summary that your own summarizer writes, without changing the run's transcript.
// Guide: docs/guides/context.md, "The steps" and "Failure cases".
import { type CompactionMemo, type CompactionOptions, compaction } from '@lugos/context'
import {
  defineAgent,
  LugosConfigError,
  type Message,
  type ModelStreamPart,
  type ReportedUsage,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const search = (n: number): ModelStreamPart[] => [
  { type: 'tool-call', callId: `c${n}`, name: 'search', input: JSON.stringify({ page: n }) },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 100, outputTokens: 5 },
  },
]
const done: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'The report is ready.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 100, outputTokens: 5 },
  },
]

describe('keep a long run inside the context window', () => {
  it('given compaction with a size trigger, keepSteps 2, chunkSteps 2, your summarizer and a Map memo, when a run of six steps is made, then later model calls send [system, summary, last steps], and the summarizer’s usage reaches onUsage, not the run', async () => {
    const model = fakeModel([search(1), search(2), search(3), search(4), search(5), done])
    const summarized: (readonly Message[])[] = []
    const spent: ReportedUsage[] = []
    // Your summarizer: in production, a model call of your own whose user message holds the head.
    const summarize: CompactionOptions['summarize'] = async (head) => {
      summarized.push(head)
      const steps = head.filter((message) => message.role === 'assistant').length
      return {
        text: `Pages 1 to ${steps} searched.`,
        usage: { inputTokens: 400, outputTokens: 30 },
      }
    }
    const memo: CompactionMemo = new Map<string, string>()
    const agent = defineAgent({
      name: 'researcher',
      instructions: 'Write the report.',
      model,
      tools: [
        {
          name: 'search',
          description: 'Searches one page.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: (input) => `page ${JSON.stringify(input)}: ${'text '.repeat(50)}`,
        },
      ],
      middleware: [
        compaction({
          // A monotone trigger: the transcript only grows, so once true it stays true.
          trigger: ({ requestBytes }) => requestBytes > 1_000,
          summarize,
          keepSteps: 2,
          chunkSteps: 2,
          memo,
          onUsage: (usage) => spent.push(usage),
        }),
      ],
      budget: { maxSteps: 6 },
    })

    const result = await agent.run('Search pages until the report is ready.').result

    expect(result.output).toBe('The report is ready.')
    const last = model.requests.at(-1)?.messages ?? []
    expect(last[0]).toEqual({ role: 'system', content: 'Write the report.' })
    expect(last[1]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Pages 1 to 2 searched.' }],
    })
    // At least the last two steps are sent verbatim: the cut moves by whole chunks of two steps.
    expect(last.slice(2).filter((message) => message.role === 'assistant')).toHaveLength(3)
    // The summarizer ran once per move of the cut, and its usage is yours to count.
    expect(summarized.length).toBeGreaterThan(0)
    expect(spent).toHaveLength(summarized.length)
    // The run's usage holds the six model calls only.
    expect(result.usage).toEqual({ inputTokens: 600, outputTokens: 30 })
  })

  it('given keepSteps 0, when compaction is built, then it throws LugosConfigError', () => {
    expect(() =>
      compaction({
        trigger: () => true,
        summarize: async () => ({ text: '' }),
        keepSteps: 0,
        chunkSteps: 1,
        memo: new Map(),
      }),
    ).toThrow(LugosConfigError)
  })
})
