// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: validate what a tool returns, so the model never receives a value you did not mean to
// send. Guide: https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#the-steps
import type { Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

/** Runs `tool` once through an agent and returns what the model received for that tool call. */
async function callOnce(tool: Tool) {
  const model = fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: tool.name, input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ])
  const agent = defineAgent({ name: 'shelf', model, tools: [tool], budget: { maxSteps: 3 } })
  const run = agent.run('Go.')
  const results = []
  for await (const event of run) if (event.type === 'tool.result') results.push(event.result)
  return { results, model, result: await run.result }
}

describe('validate what a tool returns', () => {
  it('given a tool whose output schema trims and defaults its value, when it returns, then the model receives the validated value, not the raw one', async () => {
    const shelf = defineTool({
      name: 'shelf_of',
      description: 'Where a book is shelved.',
      input: z.object({}),
      output: z.object({ shelf: z.string().trim(), floor: z.number().default(0) }),
      effect: 'read',
      execute: () => ({ shelf: '  B12  ' }),
    })

    const { results } = await callOnce(shelf)

    expect(results).toMatchObject([{ kind: 'value', output: { shelf: 'B12', floor: 0 } }])
  })

  it('FR-TL2: given a tool with an output schema that returns a value the schema refuses, when it runs, then the model receives an output_invalid error result that does not contain the value, and the run continues', async () => {
    const count = defineTool({
      name: 'count_copies',
      description: 'Count the copies of a book.',
      input: z.object({}),
      output: z.number().int(),
      effect: 'read',
      execute: () => 'internal: shelf B, vault code 0000', // a bug that would leak a secret
    })

    const { results, model, result } = await callOnce(count)

    expect(results).toMatchObject([{ kind: 'error', output: { code: 'output_invalid' } }])
    expect(JSON.stringify(model.requests[1]?.messages)).not.toContain('vault code')
    expect([result.stopReason, result.output]).toEqual(['end', 'Done.'])
  })
})
