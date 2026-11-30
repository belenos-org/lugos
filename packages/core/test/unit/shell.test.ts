// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Middleware,
  ModelPort,
  SerializedRunState,
  StepContext,
  Tool,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError, LugosError } from '../../src/index.ts'
import { deferred, scriptedModel, textTurn, toolTurn } from '../support/scripted-model.ts'

describe('the shell', () => {
  it('uses random ids by default and aborts the rest of the run after a break before result is read', async () => {
    const run = defineAgent({
      name: 'a',
      model: scriptedModel([textTurn(['a', 'b'])]),
      budget: { maxSteps: 1 },
    }).run('x')
    const first: AgentEvent[] = []
    for await (const event of run) {
      first.push(event)
      break
    }
    expect(first[0]).toMatchObject({ type: 'run.started', agent: 'a' })
    expect(first[0]?.type === 'run.started' && first[0].runId).toMatch(/^[0-9a-f-]{36}$/)
    expect(await run.result).toMatchObject({ stopReason: 'aborted' })
  })

  it('turns a failing model call into run.error and stops reading after an error part', async () => {
    const failing: ModelPort = {
      id: 'test:failing',
      // biome-ignore lint/correctness/useYield: the model fails before its first part
      async *stream() {
        throw Object.assign(new Error('unavailable'), { name: 'ProviderError', code: '503' })
      },
    }
    const failed = await defineAgent({ name: 'a', model: failing, budget: { maxSteps: 1 } }).run(
      'x',
    ).result
    expect(failed.error).toEqual({ name: 'ProviderError', message: 'unavailable', code: '503' })

    const parts = scriptedModel([
      [
        { type: 'error', error: new Error('cut') },
        { type: 'text-delta', delta: 'late' },
      ],
    ])
    const events: AgentEvent[] = []
    for await (const event of defineAgent({ name: 'a', model: parts, budget: { maxSteps: 1 } }).run(
      'x',
    )) {
      events.push(event)
    }
    expect(events.at(-1)).toEqual({ type: 'run.error', error: { name: 'Error', message: 'cut' } })
    expect(events.some((event) => event.type === 'text.delta')).toBe(false)
  })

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

  it('rejects a maxParallelTools that is not a positive integer', () => {
    const model = scriptedModel([])
    for (const maxParallelTools of [0, 1.5]) {
      expect(() =>
        defineAgent({ name: 'a', model, maxParallelTools, budget: { maxSteps: 1 } }),
      ).toThrow(LugosConfigError)
    }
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

  it('ends the run with one run.error, as the last event, when an after hook interrupts or a hook throws', async () => {
    const look: Tool = {
      name: 'look',
      description: 'Looks.',
      inputSchema: {},
      effect: 'read',
      execute: () => 'seen',
    }
    const cases: readonly (readonly [Middleware, object])[] = [
      [
        { afterModel: () => ({ kind: 'interrupt', reason: 'ask' }) },
        { name: 'LugosConfigError', code: 'config_invalid' },
      ],
      [
        { afterTool: () => ({ kind: 'interrupt', reason: 'ask' }) },
        { name: 'LugosConfigError', code: 'config_invalid' },
      ],
      [
        {
          beforeModel: () => {
            throw new LugosError('quota_exceeded', 'over quota')
          },
        },
        { name: 'LugosError', code: 'quota_exceeded', message: 'over quota' },
      ],
      [
        { beforeTool: () => Promise.reject(new TypeError('broken hook')) },
        { name: 'TypeError', message: 'broken hook' },
      ],
    ]
    for (const [middleware, error] of cases) {
      const run = defineAgent({
        name: 'a',
        model: scriptedModel([toolTurn([['c1', 'look', '{}']]), textTurn(['ok'])]),
        tools: [look],
        middleware: [middleware],
        budget: { maxSteps: 2 },
      }).run('x')
      const events: AgentEvent[] = []
      for await (const event of run) events.push(event)
      const ends = events.filter(
        (event) => event.type === 'run.finished' || event.type === 'run.error',
      )
      expect(ends).toEqual([events.at(-1)])
      expect(events.at(-1)).toMatchObject({ type: 'run.error', error })
      expect(await run.result).toMatchObject({ error })
    }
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

  it('rejects a run without input or state, a resume with input or another version, and a missing answer', async () => {
    const agent = defineAgent({
      name: 'a',
      model: scriptedModel([]),
      middleware: [{ beforeModel: () => ({ kind: 'interrupt', reason: 'ok?' }) }],
      budget: { maxSteps: 1 },
    })
    const state = (await agent.run('x').result).state
    if (state === undefined) throw new Error('no state')
    expect(() => agent.run(undefined)).toThrow(LugosConfigError)
    expect(() => agent.run('x', { resume: state })).toThrow(LugosConfigError)
    // @ts-expect-error: a state of another version is a misuse
    const future: SerializedRunState = { ...state, version: 2 }
    expect(() => agent.run(undefined, { resume: future })).toThrow(
      'a resumed run takes no input and a state of version 1',
    )
    expect(() => agent.run(undefined, { resume: state })).toThrow('no answer to approval request')
  })
})
