// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, Middleware, ModelPort, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

function agent(model: ModelPort, middleware: readonly Middleware[], maxSteps = 3) {
  const executed: string[] = []
  const tool = (name: string): Tool => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: 'write',
    execute: () => {
      executed.push(name)
      return 'done'
    },
  })
  const tools = [tool('send'), tool('look')]
  return {
    executed,
    agent: defineAgent({
      name: 'a',
      model,
      tools,
      middleware,
      budget: { maxSteps },
      ...settings(),
    }),
  }
}

describe('middleware decisions', () => {
  it('FR-M1: given beforeModel returns deny, when a step starts, then a decision event is emitted, the run ends with denied, and the model is not called', async () => {
    const model = scriptedModel([textTurn(['never'])])
    const deny: Middleware = { beforeModel: () => ({ kind: 'deny', reason: 'closed' }) }
    const events = await collect(agent(model, [deny]).agent.run('Go'))
    expect(events.filter((event) => event.type === 'decision')).toEqual([
      { type: 'decision', hook: 'beforeModel', decision: { kind: 'deny', reason: 'closed' } },
    ])
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'denied' })
    expect(model.requests).toHaveLength(0)
  })

  it('FR-M2: given beforeTool returns deny or guide, when a tool call arrives, then the tool does not run; a denied result or the feedback goes back to the model; the run continues', async () => {
    const model = scriptedModel([
      toolTurn([
        ['c1', 'send', '{}'],
        ['c2', 'look', '{}'],
      ]),
      textTurn(['ok']),
    ])
    const gate: Middleware = {
      beforeTool: async (_ctx, call) =>
        call.name === 'send'
          ? { kind: 'deny', reason: 'sending is off' }
          : { kind: 'guide', feedback: 'read the cache instead' },
    }
    const { agent: guarded, executed } = agent(model, [gate])
    const run = guarded.run('Go')
    const events = await collect(run)
    expect(executed).toEqual([])
    expect(model.requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          callId: 'c1',
          name: 'send',
          kind: 'denied',
          output: { code: 'denied', message: 'sending is off' },
        },
        {
          type: 'tool-result',
          callId: 'c2',
          name: 'look',
          kind: 'value',
          output: 'read the cache instead',
        },
      ],
    })
    expect(
      events
        .filter((event) => event.type === 'decision')
        .map((event) => event.type === 'decision' && event.hook),
    ).toEqual(['beforeTool', 'beforeTool'])
    expect(await run.result).toMatchObject({ stopReason: 'end', output: 'ok' })
  })

  it('FR-M3: given afterModel returns guide, when a reply arrives, then the reply is discarded but charged, the feedback is added, and a new step starts (it counts towards maxSteps)', async () => {
    const script = () =>
      scriptedModel([textTurn(['long answer'], 10, 5), textTurn(['short'], 20, 2)])
    let replies = 0
    const brief: Middleware = {
      afterModel: () =>
        replies++ === 0 ? { kind: 'guide', feedback: 'Be brief.' } : { kind: 'proceed' },
    }
    const model = script()
    const run = agent(model, [brief]).agent.run('Go')
    const events = await collect(run)
    expect(model.requests[1]?.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Go' }] },
      { role: 'user', content: [{ type: 'text', text: 'Be brief.' }] },
    ])
    expect(events.filter((event) => event.type === 'step.started')).toHaveLength(2)
    expect(await run.result).toMatchObject({
      stopReason: 'end',
      output: 'short',
      usage: { inputTokens: 30, outputTokens: 7 },
    })

    replies = 0
    const limited = await agent(script(), [brief], 1).agent.run('Go').result
    expect(limited).toMatchObject({
      stopReason: 'max_steps',
      usage: { inputTokens: 10, outputTokens: 5 },
    })
  })

  it('FR-M4: given two middleware and the first returns deny, when a hook runs, then the second is not called', async () => {
    const consulted: string[] = []
    const first: Middleware = { beforeModel: () => ({ kind: 'deny', reason: 'no' }) }
    const second: Middleware = {
      beforeModel: () => {
        consulted.push('second')
        return { kind: 'proceed' }
      },
    }
    const result = await agent(scriptedModel([textTurn(['x'])]), [first, second]).agent.run('Go')
      .result
    expect(result.stopReason).toBe('denied')
    expect(consulted).toEqual([])
  })
})
