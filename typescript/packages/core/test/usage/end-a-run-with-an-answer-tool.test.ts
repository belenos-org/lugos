// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make the model answer through a tool: `endOn` names the end tool, whose returned value
// ends the run as `result.output`. The run is then in tool-only mode: every request requires a
// tool call by default, no text reaches the events, and a reply without a tool call is an error.
// Guide: packages/core/README.md, API surface, `AgentConfig.toolChoice`, `endOn`, `streamText`.

import {
  type AgentEvent,
  defineAgent,
  type JsonValue,
  LugosConfigError,
  type Middleware,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type Tool,
  type ToolChoice,
} from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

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

const finish: ModelStreamPart = {
  type: 'finish',
  finishReason: { unified: 'tool-calls' },
  usage: { inputTokens: 10, outputTokens: 5 },
}
const calls = (...called: [callId: string, name: string, input: string][]): ModelStreamPart[] => [
  { type: 'text-delta', delta: 'Let me see.' },
  ...called.map(
    ([callId, name, input]): ModelStreamPart => ({ type: 'tool-call', callId, name, input }),
  ),
  finish,
]

const search: Tool = {
  name: 'search',
  description: 'Search the knowledge base.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ passages: ['lugos is a small TypeScript SDK for agents.'] }),
}
const answer: Tool = {
  name: 'answer',
  description: 'Give the final answer as a card.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  effect: 'read',
  execute: (input) => ({ card: input }),
}

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('end a run with an answer tool', () => {
  it("given endOn: 'answer', when the model searches then calls answer, then every request requires a tool call, no text is emitted and the answer tool's value is the output", async () => {
    const { model, requests } = scriptedModel([
      calls(['c1', 'search', '{}']),
      calls(['c2', 'answer', '{"text":"A small SDK."}']),
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [search, answer],
      endOn: 'answer',
      budget: { maxSteps: 4 },
    })

    const run = agent.run('What is lugos?')
    const events = await eventsOf(run)
    const result = await run.result

    const required: ToolChoice = 'required'
    expect(requests.map((request) => request.toolChoice)).toEqual([required, required])
    expect(events.some((event) => event.type === 'text.delta')).toBe(false)
    expect(events.at(-1)).toEqual({
      type: 'run.finished',
      stopReason: 'end',
      output: { card: { text: 'A small SDK.' } },
    })
    expect(result.output).toEqual({ card: { text: 'A small SDK.' } })
    expectTypeOf(result.output).toEqualTypeOf<JsonValue | undefined>()
  })

  it('given a reply that calls answer twice, when both return, then the later tool call in reply order gives the output', async () => {
    const { model } = scriptedModel([
      calls(['c1', 'answer', '{"text":"draft"}'], ['c2', 'answer', '{"text":"final"}']),
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [answer],
      endOn: 'answer',
      budget: { maxSteps: 2 },
    })

    expect((await agent.run('Answer.').result).output).toEqual({ card: { text: 'final' } })
  })

  it('given an afterTool hook that denies the first answer, when the model answers again, then the denied value goes back to the model and only the later answer ends the run', async () => {
    let checked = 0
    const factCheck: Middleware = {
      afterTool: (_ctx, call) =>
        call.name === 'answer' && checked++ === 0
          ? { kind: 'deny', reason: 'cite a source' }
          : { kind: 'proceed' },
    }
    const { model, requests } = scriptedModel([
      calls(['c1', 'answer', '{"text":"Trust me."}']),
      calls(['c2', 'answer', '{"text":"Per the docs: a small SDK."}']),
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [answer],
      middleware: [factCheck],
      endOn: 'answer',
      budget: { maxSteps: 3 },
    })

    const result = await agent.run('What is lugos?').result

    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          callId: 'c1',
          name: 'answer',
          kind: 'denied',
          output: { code: 'denied', message: 'cite a source' },
        },
      ],
    })
    expect(result).toMatchObject({
      stopReason: 'end',
      output: { card: { text: 'Per the docs: a small SDK.' } },
    })
  })

  it('given a reply with text and no tool call, when it arrives in tool-only mode, then the run ends with run.error tool_call_missing', async () => {
    const { model } = scriptedModel([
      [
        { type: 'text-delta', delta: 'lugos is a small SDK.' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [answer],
      endOn: 'answer',
      budget: { maxSteps: 2 },
    })

    const events = await eventsOf(agent.run('What is lugos?'))

    expect(events.some((event) => event.type === 'text.delta')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'run.error', error: { code: 'tool_call_missing' } })
  })

  it('given a tool choice, when the agent is defined, then a named choice may only be the end tool, required needs endOn, and endOn must name one of the tools', () => {
    const { model, requests } = scriptedModel([])
    const base = { name: 'reader', model, tools: [search, answer], budget: { maxSteps: 2 } }
    const named: ToolChoice = { type: 'tool', name: 'answer' }

    expect(() => defineAgent({ ...base, endOn: 'answer', toolChoice: named })).not.toThrow()
    expect(() => defineAgent({ ...base, endOn: 'answer', toolChoice: 'auto' })).not.toThrow()
    expect(() =>
      defineAgent({ ...base, endOn: 'answer', toolChoice: { type: 'tool', name: 'search' } }),
    ).toThrow(LugosConfigError)
    expect(() => defineAgent({ ...base, toolChoice: named })).toThrow(LugosConfigError)
    expect(() => defineAgent({ ...base, toolChoice: 'required' })).toThrow(LugosConfigError)
    expect(() => defineAgent({ ...base, endOn: 'answer', toolChoice: 'none' })).toThrow(
      LugosConfigError,
    )
    expect(() => defineAgent({ ...base, endOn: 'reply' })).toThrow(
      'endOn names an unknown tool: reply',
    )
    expect(() => defineAgent({ ...base, endOn: 'answer', streamText: 'live' })).toThrow(
      LugosConfigError,
    )
    // The end tool's value is the output: an output schema as well would be a second answer.
    const output = {
      schema: { type: 'object' },
      validate: {
        '~standard': { version: 1, vendor: 'example', validate: (value: unknown) => ({ value }) },
      },
    } as const
    expect(() =>
      // @ts-expect-error the types already refuse endOn with output; JavaScript callers get the error
      defineAgent({ ...base, endOn: 'answer', output }),
    ).toThrow(LugosConfigError)
    expect(requests).toHaveLength(0)
  })
})
