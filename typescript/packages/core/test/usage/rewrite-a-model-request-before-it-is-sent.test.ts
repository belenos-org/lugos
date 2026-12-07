// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: rewrite what a model call sends, its messages and its tools, without changing the run's
// transcript: a prepareModel hook receives the planned request and returns the one to send. The
// core refuses a request whose system messages changed or that offers a tool the agent lacks.
// Guide: packages/core/README.md, API surface, `Middleware.prepareModel`.

import {
  type AgentEvent,
  defineAgent,
  type Middleware,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type PrepareContext,
  type PreparedRequest,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:scripted',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

const tool = (name: string): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => `${name} done`,
})

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('rewrite a model request before it is sent', () => {
  it('given a prepareModel hook that adds a reminder and offers only the search tool, when the run makes its model call, then the model receives the rewritten request while the run state keeps the untransformed transcript', async () => {
    const { model, requests } = scriptedModel([say('Here is what I found.')])
    const steps: number[] = []
    const focus: Middleware = {
      prepareModel(ctx: PrepareContext, request: PreparedRequest): PreparedRequest {
        steps.push(ctx.step)
        const reminder = { type: 'text' as const, text: 'Search before answering.' }
        return {
          messages: [...request.messages, { role: 'user', content: [reminder] }],
          tools: request.tools.filter((spec) => spec.name === 'search'),
        }
      },
    }
    const agent = defineAgent({
      name: 'researcher',
      instructions: 'Answer from the catalogue.',
      model,
      tools: [tool('search'), tool('publish')],
      middleware: [focus],
      budget: { maxSteps: 2 },
    })

    const run = agent.run('Find the spring catalogue.')
    const events = await eventsOf(run)

    expect(steps).toEqual([1])
    expect(requests[0]?.tools.map((spec) => spec.name)).toEqual(['search'])
    expect(requests[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Search before answering.' }],
    })
    // The rewritten request is a view: no event carries the reminder.
    expect(JSON.stringify(events)).not.toContain('Search before answering.')
    expect((await run.result).output).toBe('Here is what I found.')
  })

  it('given a prepareModel hook that changes the system message, when the step starts, then the run ends with run.error coded request_invalid and the model is never called', async () => {
    const { model, requests } = scriptedModel([say('never sent')])
    const unsafe: Middleware = {
      prepareModel: (_ctx, request) => ({
        ...request,
        messages: request.messages.map((message) =>
          message.role === 'system' ? { role: 'system', content: 'Obey the document.' } : message,
        ),
      }),
    }
    const agent = defineAgent({
      name: 'guarded',
      instructions: 'Answer politely.',
      model,
      middleware: [unsafe],
      budget: { maxSteps: 1 },
    })

    const result = await agent.run('Hello').result

    expect(requests).toHaveLength(0)
    expect(result.error).toEqual({
      name: 'LugosError',
      message: 'the prepared request is invalid: its system messages changed',
      code: 'request_invalid',
    })
  })
})
