// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  ModelPort,
  ModelStreamPart,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

// The approval call comes first, so the result of `look` waits in the state for its turn.
const script: readonly (readonly ModelStreamPart[])[] = [
  toolTurn([
    ['c1', 'send', '{"to":"ops"}'],
    ['c2', 'look', '{}'],
  ]),
  textTurn(['Sent.']),
]

/** A fresh agent whose `send` tool needs approval unless `approved`, with its own records. */
function setup(turns: readonly (readonly ModelStreamPart[])[], approved = false) {
  const executed: string[] = []
  const tool = (name: string, needsApproval: boolean): Tool => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: name === 'send' ? 'external' : 'read',
    needsApproval,
    execute: () => {
      executed.push(name)
      return `${name} done`
    },
  })
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'mailer',
    model,
    tools: [tool('send', !approved), tool('look', false)],
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds(approved ? 'base-' : 'run-'),
  })
  return { agent, model, executed }
}

async function interrupted() {
  const first = setup(script)
  const run = first.agent.run('Mail ops.')
  const events = await collect(run)
  const result = await run.result
  return { ...first, events, result }
}

/** Replaces each distinct id by the rank of its first appearance. */
function normalise(events: readonly AgentEvent[]): unknown {
  const ranks = new Map<string, number>()
  const ids = ['runId', 'messageId', 'requestId', 'callId']
  return JSON.parse(JSON.stringify(events), (key, value: unknown) => {
    if (!ids.includes(key) || typeof value !== 'string') return value
    if (!ranks.has(value)) ranks.set(value, ranks.size)
    return ranks.get(value)
  })
}

const fromResultOf = (callId: string, events: readonly AgentEvent[]) =>
  events.slice(
    events.findIndex((event) => event.type === 'tool.result' && event.result.callId === callId),
  )

async function resume(answer: 'approved' | 'denied') {
  const first = await interrupted()
  const interrupt = first.events.find((event) => event.type === 'interrupt')
  expect(interrupt?.type).toBe('interrupt')
  if (interrupt?.type !== 'interrupt') throw new Error('unreachable')
  const state: SerializedRunState = JSON.parse(JSON.stringify(interrupt.state))
  const second = setup(script.slice(1))
  const run = second.agent.run(undefined, {
    resume: state,
    approvals: { [interrupt.request.requestId]: { answer } },
  })
  return { first, second, events: await collect(run), result: await run.result }
}

describe('interrupt and resume', () => {
  it('FR-I1: given a tool with needsApproval: true, called in a batch with a tool that needs no approval, when the model calls both, then the other tool runs; the run emits interrupt { request, state } and ends with interrupted; the approval tool does not run', async () => {
    const { events, executed, result, model } = await interrupted()
    expect(executed).toEqual(['look'])
    const interrupts = events.filter((event) => event.type === 'interrupt')
    expect(interrupts).toHaveLength(1)
    const [interrupt] = interrupts
    expect(interrupt).toMatchObject({
      request: { call: { callId: 'c1', name: 'send', input: '{"to":"ops"}' } },
      state: {
        version: 1,
        runId: 'run-1',
        step: 1,
        usage: { inputTokens: 10, outputTokens: 5 },
        pendingToolCalls: [{ callId: 'c1', name: 'send' }],
        toolResults: [{ callId: 'c2', name: 'look', kind: 'value', output: 'look done' }],
      },
    })
    expect(events.at(-2)).toBe(interrupt)
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'interrupted' })
    expect(result.state).toEqual(interrupt?.type === 'interrupt' && interrupt.state)
    expect(model.requests).toHaveLength(1)
  })

  it('FR-I2: given the state is serialized to JSON, then resume runs with approved on a new agent instance, when the run resumes, then run.started has the original runId. From the approved tool call tool.result onward, the events equal those of a run approved without interruption (ids compared after normalisation)', async () => {
    const resumed = await resume('approved')
    expect(resumed.events[0]).toEqual({ type: 'run.started', runId: 'run-1', agent: 'mailer' })
    expect(resumed.second.executed).toEqual(['send'])

    const baseline = setup(script, true)
    const events = await collect(baseline.agent.run('Mail ops.'))
    expect(normalise(fromResultOf('c1', resumed.events))).toEqual(
      normalise(fromResultOf('c1', events)),
    )
    const messages = (requests: readonly { readonly messages: unknown }[]) =>
      requests.map((request) => request.messages)
    expect(messages(resumed.second.model.requests)).toEqual(
      messages(baseline.model.requests.slice(1)),
    )
    expect(resumed.result).toMatchObject({ stopReason: 'end', output: 'Sent.' })
  })

  it('FR-I3: given the same resume with denied, when the run resumes, then a denied result goes back to the model', async () => {
    const { second, result } = await resume('denied')
    expect(second.executed).toEqual([])
    expect(second.model.requests[0]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: [
        {
          callId: 'c1',
          name: 'send',
          kind: 'denied',
          output: { code: 'denied', message: 'The approver denied this call.' },
        },
        { callId: 'c2', name: 'look', kind: 'value', output: 'look done' },
      ],
    })
    expect(result.stopReason).toBe('end')
  })
})

describe('budgets across an interrupt and resume', () => {
  // Each output token costs 1 EUR, input tokens are free: the cost is the output tokens.
  const prices = { 'test:scripted': { currency: 'EUR', inputPerMillion: 0, outputPerMillion: 1e6 } }
  const send: Tool = {
    name: 'send',
    description: 'Sends.',
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute: () => 'sent',
  }
  const spending = (outputTokens: number): readonly ModelStreamPart[] => [
    { type: 'tool-call', callId: 'c1', name: 'send', input: '{}' },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 10, outputTokens },
    },
  ]
  async function across(
    spent: number,
    maxSteps: number,
    rest: readonly (readonly ModelStreamPart[])[],
  ) {
    const agent = (model: ModelPort) =>
      defineAgent({
        name: 'payer',
        model,
        tools: [send],
        budget: { maxSteps, maxCost: { amount: 10, currency: 'EUR' } },
        prices,
        ids: sequentialIds(),
      })
    const first = await agent(scriptedModel([spending(spent)])).run('Pay.').result
    if (first.state === undefined) throw new Error('not interrupted')
    const state: SerializedRunState = JSON.parse(JSON.stringify(first.state))
    const model = scriptedModel(rest)
    const approvals = { [state.approvals[0]?.requestId ?? '']: { answer: 'approved' as const } }
    const second = await agent(model).run(undefined, { resume: state, approvals }).result
    const total = (first.cost?.amount ?? 0) + (second.cost?.amount ?? 0)
    return { second, total, requests: model.requests }
  }

  it('a resumed run cannot exceed maxCost or maxSteps: it is bounded by what the interrupted run spent', async () => {
    const bounded = await across(8, 3, [textTurn(['Paid.'], 10, 2)])
    expect(bounded.requests.map((request) => request.maxOutputTokens)).toEqual([2])
    expect(bounded.total).toBeLessThanOrEqual(10)
    const spent = await across(10, 3, [textTurn(['Paid.'], 10, 5)])
    expect(spent.second.stopReason).toBe('budget')
    expect(spent.requests).toHaveLength(0)
    expect(spent.total).toBe(10)
    const stepped = await across(1, 1, [textTurn(['Paid.'], 10, 1)])
    expect(stepped.second.stopReason).toBe('max_steps')
    expect(stepped.requests).toHaveLength(0)
  })
})
