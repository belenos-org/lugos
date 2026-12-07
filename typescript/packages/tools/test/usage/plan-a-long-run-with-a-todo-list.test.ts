// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let a model that does not plan on its own keep a todo list during a long run. The tool is
// opt-in and costs tokens at each update: add it only where it helps. Give the agent both the tool
// and its middleware: the middleware denies a reply that calls the tool twice.
import { defineAgent, type ToolResult } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { todoTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'

describe('plan a long run with a todo list', () => {
  it('given todoTool in an agent with its middleware, when the model writes its list, then calls the tool twice in one reply, then the tool result is the list sent and both parallel calls are denied', async () => {
    const plan = [
      { content: 'Find the book', status: 'completed' },
      { content: 'Reserve it', status: 'in_progress' },
    ]
    const { tool, middleware } = todoTool()
    const model = fakeModel([
      [
        {
          type: 'tool-call',
          callId: 'c1',
          name: tool.name,
          input: JSON.stringify({ todos: plan }),
        },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        // The order of two lists sent in one reply would be ambiguous: both are denied.
        { type: 'tool-call', callId: 'c2', name: tool.name, input: '{"todos":[]}' },
        { type: 'tool-call', callId: 'c3', name: tool.name, input: '{"todos":[]}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Reserved.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const librarian = defineAgent({
      name: 'librarian',
      model,
      tools: [tool],
      middleware: [middleware],
      budget: { maxSteps: 4 },
    })

    const run = librarian.run('Reserve the book I asked about.')
    const results: ToolResult[] = []
    for await (const event of run) if (event.type === 'tool.result') results.push(event.result)

    // The list lives only in the transcript: the default name is write_todos.
    expect(results.map(({ callId, kind }) => [callId, kind])).toEqual([
      ['c1', 'value'],
      ['c2', 'denied'],
      ['c3', 'denied'],
    ])
    expect(results[0]?.output).toEqual(plan)
    expect(tool.name).toBe('write_todos')
    expect((await run.result).output).toBe('Reserved.')
  })
})
