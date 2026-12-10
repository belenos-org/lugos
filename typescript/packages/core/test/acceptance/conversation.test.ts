// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Conversations (ADR 0007, section 3): history from the store only, appended as the commit point.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  ContentPart,
  ConversationExchange,
  Message,
  ModelPort,
  ModelStreamPart,
  Tool,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import { conversationStore } from '../support/conversation-store.ts'
import { png } from '../support/media.ts'
import {
  deferred,
  fixedClock,
  schema,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

type Turns = readonly (readonly ModelStreamPart[])[]

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const tool = (name: string, needsApproval = false): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect: 'read',
  needsApproval,
  execute: () => ({ card: `${name} card` }),
})

/** A text agent with instructions over a scripted model and the given tools. */
function chat(turns: Turns, tools: readonly Tool[] = [], maxSteps = 4) {
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'chat',
    instructions: 'Be brief.',
    model,
    tools,
    budget: { maxSteps },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  return { agent, model }
}

const text = (role: 'user' | 'assistant', value: string): Message =>
  role === 'user'
    ? { role, content: [{ type: 'text', text: value }] }
    : { role, content: [{ type: 'text', text: value }] }
const runIdOf = (events: readonly AgentEvent[]) =>
  events[0]?.type === 'run.started' ? events[0].runId : undefined

describe('conversations', () => {
  it('FR-CV1: given an agent with instructions and a conversation store, a text run, an endOn run with a JSON object output and an output schema that transforms into a Date, when a second run of the same conversation starts, then its first request holds the system message, the stored exchanges as user and assistant messages and the new input, and the store holds each run input and output, JSON values before any transform', async () => {
    const store = conversationStore()
    const conversation = { store, id: 'c1' }
    const { agent, model } = chat([textTurn(['O1']), textTurn(['O2'])])
    const first = await collect(agent.run('Q1', { conversation }))
    const second = await collect(agent.run('Q2', { conversation }))
    expect(model.requests[1]?.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      text('user', 'Q1'),
      text('assistant', 'O1'),
      text('user', 'Q2'),
    ])
    const [one, two] = store.exchanges.get('c1') ?? []
    expect(one).toEqual({ runId: runIdOf(first), input: 'Q1', output: 'O1' })
    expect(two).toEqual({ runId: runIdOf(second), input: 'Q2', output: 'O2' })
    expect(runIdOf(second)).not.toBe(runIdOf(first))

    const card = { title: 'Ada', year: 1843 }
    const endModel = scriptedModel([
      toolTurn([['a1', 'answer', JSON.stringify(card)]]),
      toolTurn([['a2', 'answer', '{}']]),
    ])
    const answer: Tool = { ...tool('answer'), execute: (input) => input }
    const ender = defineAgent({
      name: 'ender',
      model: endModel,
      tools: [answer],
      endOn: 'answer',
      budget: { maxSteps: 2 },
      ids: sequentialIds(),
    })
    const endStore = conversationStore()
    await ender.run('Who?', { conversation: { store: endStore, id: 'c2' } }).result
    await ender.run('And?', { conversation: { store: endStore, id: 'c2' } }).result
    expect(endStore.exchanges.get('c2')?.[0]?.output).toEqual(card)
    expect(endModel.requests[1]?.messages.slice(0, 2)).toEqual([
      text('user', 'Who?'),
      text('assistant', JSON.stringify(card)),
    ])

    const dated = (value: unknown) =>
      typeof value === 'object' && value !== null && 'at' in value && typeof value.at === 'string'
        ? new Date(value.at)
        : undefined
    const dateStore = conversationStore()
    const dater = defineAgent({
      name: 'dater',
      model: scriptedModel([textTurn(['{"at":"2026-11-30T00:00:00.000Z"}'])]),
      output: { schema: { type: 'object' }, validate: schema(dated, 'not a date') },
      budget: { maxSteps: 1 },
    })
    const result = await dater.run('When?', { conversation: { store: dateStore, id: 'c3' } }).result
    expect(result.output).toBeInstanceOf(Date)
    const stored = dateStore.exchanges.get('c3')?.[0]?.output
    expect(stored).toEqual({ at: '2026-11-30T00:00:00.000Z' })
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored)
  })

  it('FR-CV2: given runs with a conversation that end denied, aborted, max_steps, budget, run.error or interrupted then resumed, and runs aborted during or before their append, when they finish, then only runs ending with end append, the resume appends under the original id after one load, an abort during the append still ends with end and an abort before it ends with aborted and no append', async () => {
    const store = conversationStore()
    const conversation = { store, id: 'c1' }
    const denying = defineAgent({
      name: 'denier',
      model: scriptedModel([]),
      middleware: [{ beforeModel: () => ({ kind: 'deny', reason: 'no' }) }],
      budget: { maxSteps: 1 },
    })
    const ends = [
      await denying.run('Q', { conversation }).result,
      await chat([]).agent.run('Q', { conversation, signal: AbortSignal.abort() }).result,
      await chat([toolTurn([['t1', 'look', '{}']])], [tool('look')], 1).agent.run('Q', {
        conversation,
      }).result,
      await defineAgent({
        name: 'tight',
        model: scriptedModel([]),
        budget: { maxSteps: 1, maxInputTokens: 1 },
      }).run('Q', { conversation }).result,
      await chat([[{ type: 'error', error: new Error('down') }]]).agent.run('Q', { conversation })
        .result,
    ]
    expect(ends.map((end) => end.stopReason ?? end.error?.name)).toEqual([
      'denied',
      'aborted',
      'max_steps',
      'budget',
      'Error',
    ])
    expect(store.exchanges.size).toBe(0)

    const log: string[] = []
    const resumable = conversationStore({ log })
    const steps = chat(
      [toolTurn([['p1', 'publish', '{}']]), textTurn(['Published.'])],
      [tool('publish', true)],
    )
    const counting: ModelPort = {
      id: steps.model.id,
      stream: (request) => {
        log.push('model')
        return steps.model.stream(request)
      },
    }
    const paused = await steps.agent.run('Publish.', {
      conversation: { store: resumable, id: 'c9' },
      model: counting,
    }).result
    expect(paused.stopReason).toBe('interrupted')
    expect(resumable.exchanges.size).toBe(0)
    const requestId = paused.state?.approvals[0]?.requestId ?? ''
    const resumed = await steps.agent.run(undefined, {
      resume: JSON.parse(JSON.stringify(paused.state)),
      approvals: { [requestId]: { answer: 'approved' } },
      conversation: { store: resumable },
      model: counting,
    }).result
    expect(resumed.stopReason).toBe('end')
    expect(resumable.exchanges.get('c9')).toEqual([
      { runId: paused.state?.runId, input: 'Publish.', output: 'Published.' },
    ])
    expect(log).toEqual(['load', 'model', 'model', 'append'])

    const controller = new AbortController()
    const latch = deferred()
    const slow = conversationStore({
      beforeAppend: () => {
        controller.abort()
        latch.resolve()
        return latch.promise
      },
    })
    const during = await collect(
      chat([textTurn(['Kept.'])]).agent.run('Q', {
        conversation: { store: slow, id: 'c4' },
        signal: controller.signal,
      }),
    )
    expect(during.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'Kept.' })
    expect(slow.exchanges.get('c4')).toHaveLength(1)

    const early = new AbortController()
    const untouched = conversationStore()
    const before: AgentEvent[] = []
    for await (const event of chat([textTurn(['Lost.'])]).agent.run('Q', {
      conversation: { store: untouched, id: 'c5' },
      signal: early.signal,
    })) {
      before.push(event)
      // The model call is over and the append is issued in the same transition as this event.
      if (event.type === 'usage') early.abort()
    }
    expect(before.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
    expect(untouched.calls.map((call) => call.method)).toEqual(['load'])
  })

  it('FR-CV3: given a new run with a conversation and no or an empty id, a resume of a conversation run without a conversation or with another id, and a run without a conversation resumed with a store, when run is called, then the first four throw LugosConfigError with no store call and the last resumes normally with no store call', async () => {
    const store = conversationStore()
    const { agent } = chat([textTurn(['Hi.'])])
    expect(() => agent.run('Q', { conversation: { store } })).toThrow(LugosConfigError)
    expect(() => agent.run('Q', { conversation: { store, id: '' } })).toThrow(LugosConfigError)

    const approval = [toolTurn([['p1', 'publish', '{}']]), textTurn(['Done.'])]
    const first = chat(approval, [tool('publish', true)])
    const paused = await first.agent.run('Publish.', {
      conversation: { store: conversationStore(), id: 'c1' },
    }).result
    const resume = paused.state
    if (resume === undefined) throw new Error('an interrupted run carries its state')
    const approvals = { [resume.approvals[0]?.requestId ?? '']: { answer: 'approved' } } as const
    expect(() => first.agent.run(undefined, { resume, approvals })).toThrow(LugosConfigError)
    expect(() =>
      first.agent.run(undefined, { resume, approvals, conversation: { store, id: 'c2' } }),
    ).toThrow(LugosConfigError)
    expect(store.calls).toEqual([])

    const plain = chat(approval, [tool('publish', true)])
    const plainPaused = await plain.agent.run('Publish.').result
    if (plainPaused.state === undefined) throw new Error('an interrupted run carries its state')
    const plainApprovals = {
      [plainPaused.state.approvals[0]?.requestId ?? '']: { answer: 'approved' },
    } as const
    const resumed = await plain.agent.run(undefined, {
      resume: plainPaused.state,
      approvals: plainApprovals,
      conversation: { store },
    }).result
    expect(resumed).toMatchObject({ stopReason: 'end', output: 'Done.' })
    expect(store.calls).toEqual([])
  })

  it('FR-CV4: given a store holding 25 exchanges for c1, runs with last: 3 and without last, a store whose load rejects and one whose append rejects, when runs with id c1 start, then load receives last 3 then 10, the first request holds exactly the returned exchanges as alternating user and assistant messages after the system message, and a rejection ends the run with run.error conversation_failed, with no model call after a failed load and no run.finished after a failed append', async () => {
    const held: ConversationExchange[] = Array.from({ length: 25 }, (_, at) => ({
      runId: `r${at}`,
      input: `Q${at}`,
      output: `O${at}`,
    }))
    const history = (from: number) =>
      held
        .slice(from)
        .flatMap((exchange) => [
          text('user', String(exchange.input)),
          text('assistant', String(exchange.output)),
        ])
    const queries: unknown[] = []
    for (const [last, from] of [
      [3, 22],
      [undefined, 15],
    ] as const) {
      const store = conversationStore()
      store.exchanges.set('c1', held)
      const { agent, model } = chat([textTurn(['New.'])])
      const conversation = last === undefined ? { store, id: 'c1' } : { store, id: 'c1', last }
      await agent.run('Next?', { conversation }).result
      expect(model.requests[0]?.messages).toEqual([
        { role: 'system', content: 'Be brief.' },
        ...history(from),
        text('user', 'Next?'),
      ])
      queries.push(...store.calls.flatMap((call) => (call.method === 'load' ? [call.query] : [])))
    }
    expect(queries).toEqual([{ last: 3 }, { last: 10 }])

    const failedLoad = chat([textTurn(['Never.'])])
    const loadEvents = await collect(
      failedLoad.agent.run('Q', {
        conversation: { store: conversationStore({ fail: 'load' }), id: 'c1' },
      }),
    )
    expect(loadEvents.at(-1)).toMatchObject({
      type: 'run.error',
      error: { code: 'conversation_failed' },
    })
    expect(failedLoad.model.requests).toHaveLength(0)

    const failedAppend = chat([textTurn(['Lost.'])])
    const appendEvents = await collect(
      failedAppend.agent.run('Q', {
        conversation: { store: conversationStore({ fail: 'append' }), id: 'c1' },
      }),
    )
    expect(appendEvents.at(-1)).toMatchObject({
      type: 'run.error',
      error: { code: 'conversation_failed' },
    })
    expect(appendEvents.some((event) => event.type === 'run.finished')).toBe(false)
  })
})

// A conversation whose run input holds parts (M20, ADR 0025 §5).
describe('conversations of parts', () => {
  it('FR-MED10: given a conversation whose first run input holds an image, when the second run starts, then its request holds the first input’s parts before its own input, the store keeps them, and a text exchange is unchanged', async () => {
    const store = conversationStore()
    const model = scriptedModel([textTurn(['A chart.']), textTurn(['Rising.']), textTurn(['Hi.'])])
    const agent = defineAgent({
      name: 'a',
      instructions: 'Describe.',
      model,
      budget: { maxSteps: 1 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    const first: ContentPart[] = [{ type: 'text', text: 'What is this?' }, png]

    await agent.run(first, { conversation: { store, id: 'c1' } }).result
    await agent.run('Which trend?', { conversation: { store, id: 'c1' } }).result
    expect(model.requests[1]?.messages).toEqual([
      { role: 'system', content: 'Describe.' },
      { role: 'user', content: first },
      { role: 'assistant', content: [{ type: 'text', text: 'A chart.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Which trend?' }] },
    ])
    expect(store.exchanges.get('c1')?.map((exchange) => exchange.input)).toEqual([
      first,
      'Which trend?',
    ])

    // A text exchange keeps its string input, and comes back as one text part.
    await agent.run('Hello', { conversation: { store, id: 'c2' } }).result
    expect(store.exchanges.get('c2')).toEqual([{ runId: 'id-5', input: 'Hello', output: 'Hi.' }])
  })
})
