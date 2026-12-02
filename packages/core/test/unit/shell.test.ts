// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, Middleware, StepContext, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { deferred, scriptedModel, textTurn, toolTurn } from '../support/scripted-model.ts'

describe('the shell', () => {
  it('runs at most 4 tool calls at a time by default, and sends undefined back as null', async () => {
    const fourRunning = deferred()
    let running = 0
    let most = 0
    const wait: Tool = {
      name: 'wait',
      description: 'Waits.',
      inputSchema: {},
      effect: 'read',
      async execute() {
        most = Math.max(most, ++running)
        if (running === 4) fourRunning.resolve()
        await fourRunning.promise
        running -= 1
        return undefined
      },
    }
    const calls = ['1', '2', '3', '4', '5'].map((id) => [id, 'wait', '{}'] as const)
    const model = scriptedModel([toolTurn(calls), textTurn(['ok'])])
    const result = await defineAgent({
      name: 'a',
      model,
      tools: [wait],
      budget: { maxSteps: 2 },
    }).run('x').result

    expect(most).toBe(4)
    expect(result.stopReason).toBe('end')
    expect(model.requests[1]?.messages.at(-1)?.content).toHaveLength(5)
    expect(model.requests[1]?.messages.at(-1)?.content[4]).toMatchObject({
      kind: 'value',
      output: null,
    })
  })

  it('passes each hook its step context, with the usage charged so far, the reply, the tool call and its result', async () => {
    const seen: unknown[] = []
    const watch: Middleware<string> = {
      afterModel(ctx: StepContext<string>, reply) {
        seen.push([ctx.runId, ctx.step, ctx.context, reply.content.length, ctx.usage])
        return { kind: 'proceed' }
      },
      afterTool(_ctx, call, result) {
        seen.push([call.callId, result.output])
        return { kind: 'guide', feedback: 'checked' }
      },
    }
    const echo: Tool = {
      name: 'echo',
      description: 'Echoes.',
      inputSchema: {},
      effect: 'read',
      execute: () => 'raw',
    }
    const model = scriptedModel([toolTurn([['c1', 'echo', '{}']]), textTurn(['ok'])])
    const run = defineAgent<string>({
      name: 'a',
      model,
      tools: [echo],
      middleware: [{}, watch],
      budget: { maxSteps: 2 },
      ids: { next: () => 'r' },
    }).run('x', { context: 'ctx' })
    expect(await run.result).toMatchObject({ stopReason: 'end' })
    expect(seen).toEqual([
      ['r', 1, 'ctx', 1, { inputTokens: 10, outputTokens: 5 }],
      ['c1', 'raw'],
      ['r', 2, 'ctx', 1, { inputTokens: 20, outputTokens: 10 }],
    ])
    expect(model.requests[1]?.messages.at(-1)?.content[0]).toMatchObject({ output: 'checked' })
  })

  it('asks a needsApproval predicate with the validated input, and interrupts from beforeTool with a fresh id, both with the tool effect', async () => {
    const asked: unknown[] = []
    const send: Tool<{ readonly to: string }> = {
      name: 'send',
      description: 'Sends.',
      inputSchema: {},
      effect: 'external',
      needsApproval: (input, ctx) => {
        asked.push([input.to, ctx.callId])
        return Promise.resolve(input.to === 'all')
      },
      execute: (input) => input.to,
    }
    const model = scriptedModel([
      toolTurn([
        ['c1', 'send', '{"to":"me"}'],
        ['c2', 'send', '{"to":"all"}'],
      ]),
    ])
    const tools = [send]
    const events: AgentEvent[] = []
    let id = 0
    const ids = { next: () => `i${++id}` }
    for await (const event of defineAgent({
      name: 'a',
      model,
      tools,
      budget: { maxSteps: 1 },
      ids,
    }).run('x')) {
      events.push(event)
    }
    expect(asked).toEqual([
      ['me', 'c1'],
      ['all', 'c2'],
    ])
    expect(events.filter((event) => event.type === 'tool.result')).toHaveLength(1)
    expect(events.at(-2)).toMatchObject({
      request: { requestId: 'i3', reason: 'send needs approval', effect: 'external' },
    })

    const ask: Middleware = { beforeTool: () => ({ kind: 'interrupt', reason: 'check' }) }
    const again = defineAgent({
      name: 'a',
      model: scriptedModel([toolTurn([['c1', 'send', '{"to":"me"}']])]),
      tools,
      middleware: [ask],
      budget: { maxSteps: 1 },
      ids: { next: () => 'same' },
    }).run('x')
    expect(await again.result).toMatchObject({
      stopReason: 'interrupted',
      state: {
        approvals: [
          { requestId: 'same', reason: 'check', call: { callId: 'c1' }, effect: 'external' },
        ],
      },
    })
  })
})
