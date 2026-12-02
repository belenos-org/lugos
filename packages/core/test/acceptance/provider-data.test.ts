// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Provider data (ADR 0012, section 1): state a model returned that the next model call sends back.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  AssistantMessage,
  Message,
  Middleware,
  ModelRequest,
  ModelStreamPart,
  ProviderDataPart,
  SerializedRunState,
  Tool,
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

const providerData: ProviderDataPart = {
  type: 'provider-data',
  source: 's/p:m',
  data: { sig: 'x' },
}

/** FR-PD1's script: provider data, text and a tool call, then a final text. */
const script: Turns = [
  [
    providerData,
    { type: 'text-delta', delta: 'Looking.' },
    { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' } },
  ],
  textTurn(['Done.']),
]

const expectedReply: AssistantMessage = {
  role: 'assistant',
  content: [
    providerData,
    { type: 'text', text: 'Looking.' },
    { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
  ],
}

/** A tool that logs its name when it runs; `send` needs approval unless `approved`. */
function tool(name: string, log: string[], needsApproval = false): Tool {
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: name === 'send' ? 'external' : 'read',
    needsApproval,
    execute: () => {
      log.push(name)
      return `${name} done`
    },
  }
}

function setup(
  turns: Turns,
  options: {
    readonly approval?: boolean
    readonly sendApproval?: boolean
    readonly middleware?: Middleware[]
  } = {},
) {
  const log: string[] = []
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'reader',
    model,
    tools: [tool('lookup', log, options.approval), tool('send', log, options.sendApproval ?? true)],
    middleware: options.middleware ?? [],
    budget: { maxSteps: 4 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  return { log, model, agent }
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/** Whether any event holds the provider data's part, `source` or `data`, even inside a string. */
const holdsProviderData = (events: readonly AgentEvent[]) =>
  /provider-data|s\/p:m|sig/.test(JSON.stringify(events))

const assistantOf = (request: ModelRequest | undefined) =>
  request?.messages.find((message) => message.role === 'assistant')

/** The history of a saved state, with `providerData` put first in its last assistant message. */
function withProviderData(state: SerializedRunState): SerializedRunState {
  const messages = state.messages.map(
    (message, index): Message =>
      index === state.messages.length - 1 && message.role === 'assistant'
        ? { ...message, content: [providerData, ...message.content] }
        : message,
  )
  return JSON.parse(JSON.stringify({ ...state, messages }))
}

const textAndTwoCalls = [
  { type: 'text-delta', delta: 'Both.' },
  ...toolTurn([
    ['c1', 'lookup', '{}'],
    ['c2', 'send', '{}'],
  ]),
] as const

describe('provider data', () => {
  it('FR-PD1: given a scripted model whose first reply is a provider-data part (source: s/p:m, data: { sig: x }), text and a tool call, then a final text, when the agent runs, then the second model call history holds the assistant message with the provider-data part first, then the text, then the tool call, data deep-equal to what was streamed; no event carries it', async () => {
    const { model, agent } = setup(script)
    const events = await collect(agent.run('Look it up.'))
    expect(model.requests).toHaveLength(2)
    expect(assistantOf(model.requests[1])).toEqual(expectedReply)
    expect(holdsProviderData(events)).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
  })

  it('FR-PD2: given the run of FR-PD1 interrupted for approval after the first reply, serialized, then resumed in a new agent, when the resumed run makes its next model call, then its history holds the same provider-data part, unchanged', async () => {
    const first = await setup(script, { approval: true }).agent.run('Look it up.').result
    expect(first.stopReason).toBe('interrupted')
    if (first.state === undefined) throw new Error('not interrupted')
    const state: SerializedRunState = JSON.parse(JSON.stringify(first.state))
    const approvals = { [state.approvals[0]?.requestId ?? '']: { answer: 'approved' as const } }
    const second = setup(script.slice(1), { approval: true })
    const result = await second.agent.run(undefined, { resume: state, approvals }).result
    expect(second.log).toEqual(['lookup'])
    expect(assistantOf(second.model.requests[0])).toEqual(expectedReply)
    expect(result).toMatchObject({ stopReason: 'end', output: 'Done.' })
  })

  it("FR-PD4: given the run of FR-PD1, when the run ends, then no event holds the provider data's data; the first step's afterModel reply and the second step's afterModel ctx.messages do hold it", async () => {
    const seen: { step: number; reply: AssistantMessage; messages: readonly Message[] }[] = []
    const watcher: Middleware = {
      afterModel(ctx, reply) {
        seen.push({ step: ctx.step, reply, messages: ctx.messages })
        return { kind: 'proceed' }
      },
    }
    const { agent } = setup(script, { middleware: [watcher] })
    const events = await collect(agent.run('Look it up.'))
    expect(holdsProviderData(events)).toBe(false)
    expect(seen.map(({ step }) => step)).toEqual([1, 2])
    expect(seen[0]?.reply).toEqual(expectedReply)
    expect(seen[1]?.messages.filter((message) => message.role === 'assistant')).toEqual([
      expectedReply,
    ])
  })

  it('FR-PD5: given a history whose assistant message holds a provider-data part before its text and two tool calls, when a run resumes from the reply checkpoint, and another resumes with the pending batch of that reply, then each recovers exactly the two tool calls, the provider-data part neither dropped from the history nor taken as a call; nothing throws', async () => {
    const turns: Turns = [textAndTwoCalls, textTurn(['Done.'])]
    const reply: AssistantMessage = {
      role: 'assistant',
      content: [
        providerData,
        { type: 'text', text: 'Both.' },
        { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
        { type: 'tool-call', callId: 'c2', name: 'send', input: '{}' },
      ],
    }
    const toolResultIds = (request: ModelRequest | undefined) =>
      request?.messages.flatMap((message) =>
        message.role === 'tool' ? message.content.map((result) => result.callId) : [],
      )

    // The reply checkpoint of a durable run whose `send` needs no approval.
    const port = savePort()
    await port.collect(
      setup(turns, { sendApproval: false }).agent.run('Do both.', { durable: port }),
    )
    const saved = port.saves.find(({ save }) => save.point === 'reply')?.save
    if (saved === undefined || !('state' in saved)) throw new Error('no reply checkpoint')
    const recovering = setup([textTurn(['Done.'])], { sendApproval: false })
    const recovered = await recovering.agent.run(undefined, {
      resume: withProviderData(saved.state),
      durable: savePort(),
    }).result
    expect([...recovering.log].sort()).toEqual(['lookup', 'send'])
    expect(assistantOf(recovering.model.requests[0])).toEqual(reply)
    expect(toolResultIds(recovering.model.requests[0])).toEqual(['c1', 'c2'])
    expect(recovered).toMatchObject({ stopReason: 'end', output: 'Done.' })

    // The pending batch of an interrupt: `lookup` ran, `send` waits for approval.
    const first = await setup(turns).agent.run('Do both.').result
    if (first.state === undefined) throw new Error('not interrupted')
    const state = withProviderData(first.state)
    const approvals = { [state.approvals[0]?.requestId ?? '']: { answer: 'approved' as const } }
    const resumed = setup([textTurn(['Done.'])])
    const result = await resumed.agent.run(undefined, { resume: state, approvals }).result
    expect(resumed.log).toEqual(['send'])
    expect(assistantOf(resumed.model.requests[0])).toEqual(reply)
    expect(toolResultIds(resumed.model.requests[0])).toEqual(['c1', 'c2'])
    expect(result).toMatchObject({ stopReason: 'end', output: 'Done.' })
  })

  it('given a provider-data part whose data is not JSON, when it arrives, then the model call is charged and the run ends with run.error provider_data_invalid; no later part is read into the reply', async () => {
    const turns: Turns = [
      [
        { type: 'provider-data', source: 's/p', data: { n: Number.NaN } },
        { type: 'text-delta', delta: 'late' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]
    const { agent } = setup(turns)
    const events = await collect(agent.run('Go.'))
    expect(events.filter((event) => event.type === 'usage')).toHaveLength(1)
    expect(events.at(-1)).toEqual({
      type: 'run.error',
      error: {
        name: 'LugosError',
        message: 'the model reply holds provider data that is not JSON',
        code: 'provider_data_invalid',
      },
    })
    expect(events.some((event) => event.type === 'text.delta')).toBe(false)
  })
})
