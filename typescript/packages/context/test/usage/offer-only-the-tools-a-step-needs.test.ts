// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: offer the model only the tools a step needs, with your own selection rule, and see a
// hidden tool refused.
// Guide: docs/guides/context.md, "The steps" and "Failure cases".
import { type ToolSelectionOptions, toolSelection } from '@lugos/context'
import { type AgentEvent, defineAgent, type ModelStreamPart, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const tool = (name: string, effect: Tool['effect']): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect,
  execute: () => `${name} done`,
})

describe('offer only the tools a step needs', () => {
  it('given toolSelection whose select offers the search tools while the user asks a question, when the model calls a hidden tool anyway, then the request lists only the selected tools, the hidden call gets tool_not_offered and never runs, and the run goes on', async () => {
    // Your rule: a keyword here; an embedding search in production.
    const select: ToolSelectionOptions['select'] = (ctx) => {
      const last = JSON.stringify(ctx.messages.at(-1))
      return last.includes('?') ? ['search_docs'] : ['search_docs', 'open_ticket']
    }
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'open_ticket', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'See the setup page.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ] satisfies ModelStreamPart[],
    ])
    const agent = defineAgent({
      name: 'helpdesk',
      model,
      tools: [tool('search_docs', 'read'), tool('open_ticket', 'write'), tool('help', 'read')],
      middleware: [toolSelection({ select, always: ['help'] })],
      budget: { maxSteps: 2 },
    })

    const run = agent.run('How do I set it up?')
    const events: AgentEvent[] = []
    for await (const event of run) events.push(event)

    expect(model.requests[0]?.tools.map((spec) => spec.name)).toEqual(['search_docs', 'help'])
    const results = events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
    expect(results).toEqual([
      {
        callId: 'c1',
        name: 'open_ticket',
        kind: 'error',
        output: { code: 'tool_not_offered', message: 'Tool not offered at this step: open_ticket' },
      },
    ])
    expect((await run.result).output).toBe('See the setup page.')
  })
})
