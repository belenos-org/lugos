// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX15 (plan.md, M13; ADR 0016, section 8): toolSelection offers the tools `select` names, the
// `always` names and the end tool, in the agent's order; a hidden tool the model calls is refused.
import {
  defineAgent,
  type ModelStreamPart,
  type PrepareContext,
  type Tool,
  type ToolResult,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { toolSelection } from '../../src/index.ts'

const call = (callId: string, name: string, input: string): ModelStreamPart[] => [
  { type: 'tool-call', callId, name, input },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]

describe('toolSelection', () => {
  it("FR-CTX15: given toolSelection with a select returning ['c', 'x'] for tools a, b, c, d, always: ['a'] and endOn: 'b', and a model that calls d, then answers through b, when a run is made, then the request's tools are a, b, c in the agent's order, the call to d is refused with tool_not_offered and d never runs, and select receives the hook context and the planned tools", async () => {
    const executed: string[] = []
    const tool = (name: string): Tool => ({
      name,
      description: `The ${name} tool.`,
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: (input) => {
        executed.push(name)
        return input
      },
    })
    const seen: { runId: string; step: number; aborted: boolean; tools: string[] }[] = []
    const select = (ctx: PrepareContext, tools: readonly { name: string }[]) => {
      seen.push({
        runId: ctx.runId,
        step: ctx.step,
        aborted: ctx.signal.aborted,
        tools: tools.map((spec) => spec.name),
      })
      return ['c', 'x']
    }
    const model = fakeModel([call('c1', 'd', '{}'), call('c2', 'b', '"the answer"')])
    const agent = defineAgent({
      name: 'selective',
      model,
      tools: [tool('a'), tool('b'), tool('c'), tool('d')],
      endOn: 'b',
      middleware: [toolSelection({ select, always: ['a'], endOn: 'b' })],
      budget: { maxSteps: 3 },
    })

    const run = agent.run('Go.')
    const results: ToolResult[] = []
    const started: string[] = []
    for await (const event of run) {
      if (event.type === 'run.started') started.push(event.runId)
      if (event.type === 'tool.result') results.push(event.result)
    }
    const result = await run.result

    expect(model.requests.map((request) => request.tools.map((spec) => spec.name))).toEqual([
      ['a', 'b', 'c'],
      ['a', 'b', 'c'],
    ])
    expect(results[0]).toEqual({
      callId: 'c1',
      name: 'd',
      kind: 'error',
      output: { code: 'tool_not_offered', message: 'Tool not offered at this step: d' },
    })
    expect(executed).toEqual(['b'])
    expect(result.stopReason).toBe('end')
    expect(result.output).toBe('the answer')
    expect(seen).toEqual([
      { runId: started[0], step: 1, aborted: false, tools: ['a', 'b', 'c', 'd'] },
      { runId: started[0], step: 2, aborted: false, tools: ['a', 'b', 'c', 'd'] },
    ])
  })
})
