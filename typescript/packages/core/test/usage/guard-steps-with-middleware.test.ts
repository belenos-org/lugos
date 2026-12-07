// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: apply the application's rules around each step with middleware: before and after each
// model call and each tool call, a hook proceeds, denies, guides the model or interrupts the run.
// Guide: packages/core/README.md, API surface, `AgentConfig.middleware`.

import {
  type AgentEvent,
  type Decision,
  defineAgent,
  type HookName,
  type Middleware,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type StepContext,
  type Tool,
  type ToolResult,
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

const callTool = (name: string, input = '{}'): ModelStreamPart[] => [
  { type: 'tool-call', callId: `call-${name}`, name, input },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]
const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

// The application's own value, passed with run(input, { context }).
type Session = { readonly role: 'reader' | 'editor' }

const executed: string[] = []
const tool = (name: string): Tool<unknown, Session> => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect: name === 'search' ? 'read' : 'write',
  execute: () => {
    executed.push(name)
    return `${name} done`
  },
})

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

const decisions = (events: readonly AgentEvent[]) =>
  events.flatMap((event): { hook: HookName; decision: Decision }[] =>
    event.type === 'decision' ? [{ hook: event.hook, decision: event.decision }] : [],
  )
const resultsOf = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

describe('guard steps with middleware', () => {
  it('given a beforeTool hook that denies writes to readers and guides an out-of-scope search, when the model calls both, then neither tool runs, the model receives a denied result and the feedback, and the run goes on', async () => {
    executed.length = 0
    const roles: Session['role'][] = []
    const permissions: Middleware<Session> = {
      beforeTool(ctx: StepContext<Session>, call) {
        roles.push(ctx.context.role)
        if (call.name === 'publish' && ctx.context.role === 'reader') {
          return { kind: 'deny', reason: 'readers cannot publish' }
        }
        if (call.name === 'search') return { kind: 'guide', feedback: 'Search the catalogue only.' }
        return { kind: 'proceed' }
      },
    }
    const { model } = scriptedModel([
      [
        { type: 'tool-call', callId: 'p', name: 'publish', input: '{}' },
        { type: 'tool-call', callId: 's', name: 'search', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      say('I cannot publish.'),
    ])
    const agent = defineAgent<Session>({
      name: 'guarded',
      model,
      tools: [tool('publish'), tool('search')],
      middleware: [permissions],
      budget: { maxSteps: 3 },
    })

    const run = agent.run('Publish the draft.', { context: { role: 'reader' } })
    const events = await eventsOf(run)

    expect(executed).toEqual([])
    expect(roles).toEqual(['reader', 'reader'])
    expect(resultsOf(events)).toEqual([
      {
        callId: 'p',
        name: 'publish',
        kind: 'denied',
        output: { code: 'denied', message: 'readers cannot publish' },
      },
      { callId: 's', name: 'search', kind: 'value', output: 'Search the catalogue only.' },
    ])
    expect(decisions(events)).toEqual([
      { hook: 'beforeTool', decision: { kind: 'deny', reason: 'readers cannot publish' } },
      { hook: 'beforeTool', decision: { kind: 'guide', feedback: 'Search the catalogue only.' } },
    ])
    expect((await run.result).stopReason).toBe('end')
  })

  it('given a beforeModel hook that denies, when a step starts, then a decision event is emitted, the model is never called and the run ends with denied', async () => {
    const { model, requests } = scriptedModel([say('never sent')])
    const closed: Middleware = {
      beforeModel: () => ({ kind: 'deny', reason: 'outside office hours' }),
    }
    const agent = defineAgent({
      name: 'closed',
      model,
      middleware: [closed],
      budget: { maxSteps: 2 },
    })

    const events = await eventsOf(agent.run('Hi'))

    expect(requests).toHaveLength(0)
    expect(events.slice(-2)).toEqual([
      {
        type: 'decision',
        hook: 'beforeModel',
        decision: { kind: 'deny', reason: 'outside office hours' },
      },
      { type: 'run.finished', stopReason: 'denied' },
    ])
  })

  it('given a beforeModel hook that guides, when a step starts, then its feedback is added as a user message before the model call, and a later hook reads it in ctx.messages with the run id, step, usage and context', async () => {
    const { model, requests } = scriptedModel([say('Bonjour.')])
    let guided = false
    const language: Middleware = {
      beforeModel() {
        if (guided) return { kind: 'proceed' }
        guided = true
        return { kind: 'guide', feedback: 'Answer in French.' }
      },
    }
    const seen: unknown[] = []
    const audit: Middleware<Session> = {
      afterModel(ctx: StepContext<Session>) {
        const { runId, step, messages, usage, context } = ctx
        seen.push({ runId, step, messages: [...messages], usage, context })
        return { kind: 'proceed' }
      },
    }
    const agent = defineAgent<Session>({
      name: 'polyglot',
      model,
      middleware: [language, audit],
      budget: { maxSteps: 2 },
      ids: { next: () => 'run-1' },
    })

    const result = await agent.run('Hello', { context: { role: 'reader' } }).result

    expect(result.output).toBe('Bonjour.')
    const sent = [
      { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
      { role: 'user', content: [{ type: 'text', text: 'Answer in French.' }] },
    ]
    expect(requests[0]?.messages).toEqual(sent)
    expect(seen).toEqual([
      {
        runId: 'run-1',
        step: 1,
        messages: sent,
        usage: { inputTokens: 10, outputTokens: 5 },
        context: { role: 'reader' },
      },
    ])
  })

  it('given an afterModel hook that guides a reply, when the reply arrives, then the reply is dropped but charged, the feedback is added and a new step starts, counted towards maxSteps', async () => {
    const { model, requests } = scriptedModel([
      say('Sure, here is the password: hunter2'),
      say('I cannot share that.'),
    ])
    const filter: Middleware = {
      afterModel: (_ctx, reply) =>
        reply.content.some((part) => part.type === 'text' && part.text.includes('password'))
          ? { kind: 'guide', feedback: 'Never reveal credentials.' }
          : { kind: 'proceed' },
    }
    const agent = defineAgent({
      name: 'filtered',
      model,
      middleware: [filter],
      budget: { maxSteps: 2 },
    })

    const run = agent.run('What is the admin password?')
    const events = await eventsOf(run)
    const result = await run.result

    expect(result.output).toBe('I cannot share that.')
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 10 })
    expect(events.filter((event) => event.type === 'step.started')).toHaveLength(2)
    expect(requests[1]?.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What is the admin password?' }] },
      { role: 'user', content: [{ type: 'text', text: 'Never reveal credentials.' }] },
    ])
  })

  it('given an afterTool hook that redacts one result and denies another, when the tools return, then the model receives the replacements instead of what the tools returned', async () => {
    const { model, requests } = scriptedModel([
      [
        { type: 'tool-call', callId: 'a', name: 'search', input: '{}' },
        { type: 'tool-call', callId: 'b', name: 'publish', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      say('Done.'),
    ])
    const redact: Middleware = {
      afterTool: (_ctx, call, result) =>
        call.name === 'search'
          ? { kind: 'guide', feedback: `[redacted ${result.name} result]` }
          : { kind: 'deny', reason: 'publication withheld' },
    }
    const agent = defineAgent({
      name: 'redacting',
      model,
      tools: [tool('search'), tool('publish')],
      middleware: [redact],
      budget: { maxSteps: 2 },
    })

    const events = await eventsOf(agent.run('Go.'))

    const expected: ToolResult[] = [
      { callId: 'a', name: 'search', kind: 'value', output: '[redacted search result]' },
      {
        callId: 'b',
        name: 'publish',
        kind: 'denied',
        output: { code: 'denied', message: 'publication withheld' },
      },
    ]
    expect(resultsOf(events)).toEqual(expected)
    expect(requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: expected.map((result) => ({ type: 'tool-result', ...result })),
    })
  })

  it('given two middleware whose first denies, when the hook runs, then the second is never asked: the first decision other than proceed ends the chain', async () => {
    const asked: string[] = []
    const first: Middleware = {
      beforeModel() {
        asked.push('first')
        return { kind: 'deny', reason: 'first says no' }
      },
    }
    const second: Middleware = {
      beforeModel() {
        asked.push('second')
        return { kind: 'proceed' }
      },
    }
    const { model } = scriptedModel([say('never sent')])
    const agent = defineAgent({
      name: 'chain',
      model,
      middleware: [first, second],
      budget: { maxSteps: 1 },
    })

    expect((await agent.run('Hi').result).stopReason).toBe('denied')
    expect(asked).toEqual(['first'])
  })

  it('given an afterTool hook that interrupts, or a hook that throws, when it runs, then the run ends with one run.error, as the last event: only before hooks may interrupt', async () => {
    const run = async (middleware: Middleware) => {
      const { model } = scriptedModel([callTool('search'), say('Done.')])
      const agent = defineAgent({
        name: 'misused',
        model,
        tools: [tool('search')],
        middleware: [middleware],
        budget: { maxSteps: 2 },
      })
      return eventsOf(agent.run('Go.'))
    }

    const interrupting = await run({ afterTool: () => ({ kind: 'interrupt', reason: 'too late' }) })
    expect(interrupting.at(-1)).toEqual({
      type: 'run.error',
      error: {
        name: 'LugosConfigError',
        message: 'afterTool cannot interrupt a run',
        code: 'config_invalid',
      },
    })
    expect(interrupting.filter((event) => event.type === 'run.error')).toHaveLength(1)

    const throwing = await run({
      beforeTool() {
        throw Object.assign(new Error('policy service down'), { code: 'policy_unavailable' })
      },
    })
    expect(throwing.at(-1)).toEqual({
      type: 'run.error',
      error: { name: 'Error', message: 'policy service down', code: 'policy_unavailable' },
    })
  })
})
