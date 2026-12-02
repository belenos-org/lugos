// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: report an expected failure to the model with a code, without throwing. The guide's
// reserve_book returns toolError for an unavailable book:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#failure-cases
import { defineAgent, isToolError, toolError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

describe('report a tool failure to the model', () => {
  it("FR-RV1: given a tool with an output schema and a size cap that returns toolError('tool_failed', …), and one that returns a plain { code, message } object, when the model calls both, then the first error reaches the model unchanged, past the schema and the cap, the plain object is a value its schema refuses (output_invalid), and isToolError tells them apart", async () => {
    // The message is longer than the size cap of 64 bytes: a coded error is never truncated.
    const message = 'The catalogue is down; the library restarts it every night at two.'
    const plain = { code: 'tool_failed', message }
    const fetching = (name: string, returned: unknown) =>
      defineTool({
        name,
        description: 'Fetch a book page.',
        input: z.object({}),
        output: z.object({ title: z.string() }),
        effect: 'read',
        maxResultBytes: 64,
        execute: () => returned,
      })
    const coded = fetching('fetch_coded', toolError('tool_failed', message))
    const pretending = fetching('fetch_plain', plain)
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'fetch_coded', input: '{}' },
        { type: 'tool-call', callId: 'call-2', name: 'fetch_plain', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'The catalogue is down, try later.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const agent = defineAgent({
      name: 'pages',
      model,
      tools: [coded, pretending],
      budget: { maxSteps: 3 },
    })

    const results = []
    for await (const event of agent.run('Fetch the page.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }

    expect(results).toEqual([
      { callId: 'call-1', name: 'fetch_coded', kind: 'error', output: plain },
      expect.objectContaining({
        callId: 'call-2',
        kind: 'error',
        output: expect.objectContaining({ code: 'output_invalid' }),
      }),
    ])
    expect(isToolError(toolError('tool_failed', 'The catalogue is down.'))).toBe(true)
    for (const value of [plain, null, 'tool_failed']) expect(isToolError(value)).toBe(false)
  })
})
