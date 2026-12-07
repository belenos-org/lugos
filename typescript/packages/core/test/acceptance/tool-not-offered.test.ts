// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A tool hidden at a step is refused (M13, ADR 0016, section 5): `tool_not_offered`, and the
// offered names are not saved, so a recovery from a `reply` save point accepts every tool.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Middleware,
  ModelStreamPart,
  SerializedRunState,
  Tool,
  ToolResult,
} from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { savePort } from '../support/save-port.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

type Turns = readonly (readonly ModelStreamPart[])[]

const resultsOf = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

describe('tool_not_offered', () => {
  it("FR-CTX8: given tools a and b, a hook that offers only a, and a model that calls b, then b again at the next step, then answers; the same with a durable run killed after its first reply save point and recovered; the same with no hook and a call to an absent tool c, when each runs, then both calls to b get tool_not_offered, b's execute never runs and the run goes on to end; after the recovery the first step's call to b is accepted and the next step's call is refused; a beforeTool hook that denies b keeps it from running, recovery included; without a hook, c still gets unknown_tool", async () => {
    const executed: string[] = []
    const tool = (name: string): Tool => ({
      name,
      description: `The ${name} tool.`,
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => {
        executed.push(name)
        return `${name} done`
      },
    })
    const onlyA: Middleware = {
      prepareModel: (_ctx, request) => ({
        ...request,
        tools: request.tools.filter((spec) => spec.name === 'a'),
      }),
    }
    const denyB: Middleware = {
      beforeTool: (_ctx, call) =>
        call.name === 'b' ? { kind: 'deny', reason: 'b is not for you' } : { kind: 'proceed' },
    }
    const build = (turns: Turns, middleware: Middleware[]) =>
      defineAgent({
        name: 'selective',
        model: scriptedModel(turns),
        tools: [tool('a'), tool('b')],
        middleware,
        budget: { maxSteps: 4 },
        clock: fixedClock(),
        ids: sequentialIds(),
      })
    const callB = (id: string) => toolTurn([[id, 'b', '{}']])
    const notOffered = (callId: string): ToolResult => ({
      callId,
      name: 'b',
      kind: 'error',
      output: { code: 'tool_not_offered', message: 'Tool not offered at this step: b' },
    })

    // A plain run: both calls are refused, and the run goes on.
    executed.length = 0
    const plain = build([callB('c1'), callB('c2'), textTurn(['Done.'])], [onlyA]).run('Go.')
    const plainEvents: AgentEvent[] = []
    for await (const event of plain) plainEvents.push(event)
    expect(resultsOf(plainEvents)).toEqual([notOffered('c1'), notOffered('c2')])
    expect(executed).toEqual([])
    expect((await plain.result).stopReason).toBe('end')

    // A durable run recovered from its first reply save point.
    const replyState = async (middleware: Middleware[]): Promise<SerializedRunState> => {
      const port = savePort()
      const turns = [callB('c1'), callB('c2'), textTurn(['Done.'])]
      await port.collect(build(turns, middleware).run('Go.', { durable: port }))
      const reply = port.saves.find(({ save }) => save.point === 'reply')?.save
      if (reply === undefined || !('state' in reply)) throw new Error('no reply checkpoint')
      return reply.state
    }
    const recover = async (middleware: Middleware[]) => {
      executed.length = 0
      const state = await replyState(middleware)
      executed.length = 0
      const port = savePort()
      const agent = build([callB('c2'), textTurn(['Done.'])], middleware)
      const events = await port.collect(agent.run(undefined, { resume: state, durable: port }))
      return { events, executed: [...executed] }
    }

    const recovered = await recover([onlyA])
    expect(resultsOf(recovered.events)).toEqual([
      { callId: 'c1', name: 'b', kind: 'value', output: 'b done' },
      notOffered('c2'),
    ])
    expect(recovered.executed).toEqual(['b'])
    expect(recovered.events.at(-1)).toEqual({
      type: 'run.finished',
      stopReason: 'end',
      output: 'Done.',
    })

    // With a beforeTool hook that denies b, b never runs, recovery included.
    const guarded = await recover([onlyA, denyB])
    expect(guarded.executed).toEqual([])
    const [first, second] = resultsOf(guarded.events)
    expect(first).toEqual({
      callId: 'c1',
      name: 'b',
      kind: 'denied',
      output: { code: 'denied', message: 'b is not for you' },
    })
    expect(second).toEqual(notOffered('c2'))

    // Without a hook, an absent tool is still unknown.
    executed.length = 0
    const absent = build([toolTurn([['c3', 'c', '{}']]), textTurn(['Done.'])], []).run('Go.')
    const absentEvents: AgentEvent[] = []
    for await (const event of absent) absentEvents.push(event)
    expect(resultsOf(absentEvents)).toEqual([
      {
        callId: 'c3',
        name: 'c',
        kind: 'error',
        output: { code: 'unknown_tool', message: 'Unknown tool: c' },
      },
    ])
  })
})
