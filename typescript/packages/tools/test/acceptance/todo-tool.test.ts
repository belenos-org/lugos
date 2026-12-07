// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX19 (plan.md, M13; ADR 0016, section 10): todoTool replaces the whole list at each call,
// keeps it only in tool results, and its middleware denies parallel calls.
import { defineAgent, type ModelStreamPart, type ToolResult } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { todoTool } from '../../src/index.ts'

const calls = (...each: readonly [string, unknown][]): ModelStreamPart[] => [
  ...each.map(([callId, input]): ModelStreamPart => {
    return { type: 'tool-call', callId, name: 'write_todos', input: JSON.stringify(input) }
  }),
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]

describe('todoTool', () => {
  it("FR-CTX19: given todoTool() in an agent with its middleware, when the model calls it with a list of three items, then two, then twice in one reply, then with a status done, then the first two results are exactly the lists sent, both parallel calls are denied and neither runs, the invalid status gives input_invalid, the tool's effect is read and it is idempotent, and no system message changes during the run", async () => {
    const three = [
      { content: 'Read the brief', status: 'completed' },
      { content: 'Draft the plan', status: 'in_progress' },
      { content: 'Send it', status: 'pending' },
    ]
    const two = [
      { content: 'Draft the plan', status: 'completed' },
      { content: 'Send it', status: 'in_progress' },
    ]
    const model = fakeModel([
      calls(['c1', { todos: three }]),
      calls(['c2', { todos: two }]),
      calls(['c3', { todos: [] }], ['c4', { todos: two }]),
      calls(['c5', { todos: [{ content: 'Send it', status: 'done' }] }]),
      [
        { type: 'text-delta', delta: 'Sent.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const { tool, middleware } = todoTool()
    const agent = defineAgent({
      name: 'planner',
      instructions: 'Plan, then act.',
      model,
      tools: [tool],
      middleware: [middleware],
      budget: { maxSteps: 6 },
    })

    const run = agent.run('Send the plan.')
    const results: ToolResult[] = []
    for await (const event of run) if (event.type === 'tool.result') results.push(event.result)
    const result = await run.result

    expect(tool.name).toBe('write_todos')
    expect(tool.effect).toBe('read')
    expect(tool.idempotent).toBe(true)
    expect(results.slice(0, 2)).toEqual([
      { callId: 'c1', name: 'write_todos', kind: 'value', output: three },
      { callId: 'c2', name: 'write_todos', kind: 'value', output: two },
    ])
    expect(results.slice(2, 4).map(({ callId, kind }) => ({ callId, kind }))).toEqual([
      { callId: 'c3', kind: 'denied' },
      { callId: 'c4', kind: 'denied' },
    ])
    expect(results[4]).toMatchObject({ callId: 'c5', kind: 'error' })
    expect(results[4]?.output).toMatchObject({ code: 'input_invalid' })
    expect(result.stopReason).toBe('end')
    expect(result.output).toBe('Sent.')
    for (const request of model.requests) {
      expect(request.messages.filter((message) => message.role === 'system')).toEqual([
        { role: 'system', content: 'Plan, then act.' },
      ])
    }
  })
})
