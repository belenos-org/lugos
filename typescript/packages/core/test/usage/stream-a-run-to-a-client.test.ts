// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: send a run's events to a client (a browser, a log, a queue) as JSON lines, and rebuild
// the run's result on the other side with resultFromEvents, the same fold run.result uses.
// Guide: docs/guides/core.md, "The steps" (5 and 6).

import {
  type AgentEvent,
  defineAgent,
  type Middleware,
  type ModelPort,
  type ModelStreamPart,
  type RunResult,
  randomIds,
  resultFromEvents,
  type SerializedRunState,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]): ModelPort {
  let calls = 0
  return {
    id: 'test:scripted',
    async *stream() {
      const turn = turns[calls++]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${calls}`)
      yield* turn
    },
  }
}

const reply = (deltas: readonly string[], outputTokens: number): ModelStreamPart[] => [
  ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
  { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 10, outputTokens } },
]

describe('stream a run to a client', () => {
  it('given a run, when its events are sent as JSON lines, then the client rebuilds the same result with resultFromEvents', async () => {
    const agent = defineAgent({
      name: 'poet',
      model: scriptedModel([reply(['Roses ', 'are ', 'red.'], 6)]),
      budget: { maxSteps: 1 },
    })
    const run = agent.run('A short poem, please.')

    // Server side: every event is plain JSON data.
    const lines: string[] = []
    for await (const event of run) lines.push(JSON.stringify(event))
    // Client side: parse the lines back into events and fold them.
    const received: AgentEvent[] = lines.map((line) => JSON.parse(line))
    const rebuilt: RunResult = resultFromEvents(received)

    expect(rebuilt).toEqual(await run.result)
    expect(rebuilt).toEqual({
      output: 'Roses are red.',
      stopReason: 'end',
      usage: { inputTokens: 10, outputTokens: 6 },
    })
    expect(
      received.filter((event) => event.type === 'text.delta').map((event) => event.delta),
    ).toEqual(['Roses ', 'are ', 'red.'])
  })

  it('given events of several model calls, an interrupt and a run.error, when they are folded, then usage is summed, the interrupt state is kept and the error is the result’s error', () => {
    const state: SerializedRunState = {
      version: 1,
      runId: 'run-1',
      agent: 'poet',
      messages: [],
      step: 1,
      usage: { inputTokens: 10, outputTokens: 2 },
      pendingToolCalls: [],
      toolResults: [],
      approvals: [{ requestId: 'req-1', reason: 'publish needs approval' }],
    }
    const interrupted = resultFromEvents([
      { type: 'run.started', runId: 'run-1', agent: 'poet' },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 3, estimated: true } },
      {
        type: 'interrupt',
        request: { requestId: 'req-1', reason: 'publish needs approval' },
        state,
      },
      { type: 'run.finished', stopReason: 'interrupted' },
    ])
    expect(interrupted).toEqual({
      usage: { inputTokens: 30, outputTokens: 5, estimated: true },
      stopReason: 'interrupted',
      state,
    })

    const failed = resultFromEvents([
      { type: 'usage', usage: { inputTokens: 4, outputTokens: 1 } },
      {
        type: 'run.error',
        error: { name: 'LugosError', message: 'reply cut', code: 'model_incomplete' },
      },
    ])
    expect(failed).toEqual({
      usage: { inputTokens: 4, outputTokens: 1 },
      error: { name: 'LugosError', message: 'reply cut', code: 'model_incomplete' },
    })
  })

  it("given streamText: 'held' and a reply in three deltas, when it runs, then the client gets the reply's text as one text.delta, after the model call is charged and after afterModel let it through", async () => {
    const reviewed: string[] = []
    const review: Middleware = {
      afterModel(_ctx, message) {
        reviewed.push(
          message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
        )
        return { kind: 'proceed' }
      },
    }
    const held = defineAgent({
      name: 'careful',
      model: scriptedModel([reply(['Roses ', 'are ', 'red.'], 6)]),
      middleware: [review],
      streamText: 'held',
      budget: { maxSteps: 1 },
    })
    const live = defineAgent({
      name: 'eager',
      model: scriptedModel([reply(['Roses ', 'are ', 'red.'], 6)]),
      budget: { maxSteps: 1 },
    })

    const types = async (events: AsyncIterable<AgentEvent>) => {
      const seen: string[] = []
      for await (const event of events)
        seen.push(event.type === 'text.delta' ? `text:${event.delta}` : event.type)
      return seen
    }

    expect(await types(held.run('A poem.'))).toEqual([
      'run.started',
      'step.started',
      'usage',
      'text:Roses are red.',
      'run.finished',
    ])
    expect(reviewed).toEqual(['Roses are red.'])
    expect(await types(live.run('A poem.'))).toEqual([
      'run.started',
      'step.started',
      'text:Roses ',
      'text:are ',
      'text:red.',
      'usage',
      'run.finished',
    ])
  })

  it('given an agent without ids, when it runs, then each run.started a client receives carries a run id from randomIds: a random UUID', async () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    expect(randomIds.next()).toMatch(uuid)
    expect(randomIds.next()).not.toBe(randomIds.next())

    const model = scriptedModel([reply(['Hello.'], 2), reply(['Hello again.'], 2)])
    const agent = defineAgent({ name: 'greeter', model, budget: { maxSteps: 1 } })
    const runIds: string[] = []
    for (const input of ['Hi', 'Hi again']) {
      for await (const event of agent.run(input)) {
        if (event.type === 'run.started') runIds.push(event.runId)
      }
    }
    expect(runIds[0]).toMatch(uuid)
    expect(runIds[1]).toMatch(uuid)
    expect(runIds[0]).not.toBe(runIds[1])
  })
})
