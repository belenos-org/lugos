// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep a chat's history across runs. The application supplies a ConversationStore (here an
// in-memory one written in a few lines); each run of a conversation loads its last exchanges
// before the first model call and appends its own exchange when it ends with an answer.
// Guide: packages/core/README.md, API surface, `RunOptions.conversation` and `ConversationStore`.

import {
  type AgentEvent,
  type Approvals,
  type ConversationExchange,
  type ConversationStore,
  defineAgent,
  LugosConfigError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type SerializedRunState,
  type Tool,
} from '@lugos/core'
import type { StandardSchemaV1 } from '@standard-schema/spec'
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

const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

/** An in-memory store: one append per run id, the last `last` exchanges in append order. */
function memoryStore(options: { readonly fail?: 'load' | 'append' } = {}) {
  const conversations = new Map<string, ConversationExchange[]>()
  const loads: { readonly id: string; readonly last: number }[] = []
  const store: ConversationStore = {
    async load(conversationId, { last }) {
      loads.push({ id: conversationId, last })
      if (options.fail === 'load') throw new Error('the database is down')
      return (conversations.get(conversationId) ?? []).slice(-last)
    },
    async append(conversationId, exchange) {
      if (options.fail === 'append') throw new Error('the database is down')
      const held = conversations.get(conversationId) ?? []
      if (held.some((each) => each.runId === exchange.runId)) return
      conversations.set(conversationId, [...held, exchange])
    },
  }
  return { store, conversations, loads }
}

const text = (role: 'user' | 'assistant', value: string) => ({
  role,
  content: [{ type: 'text', text: value }],
})

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('continue a conversation', () => {
  it('given two runs of the same conversation, when the second starts, then its first request holds the system message, the first exchange, then the new input, and the store holds both exchanges', async () => {
    const { store, conversations, loads } = memoryStore()
    const { model, requests } = scriptedModel([say('Hello Ada.'), say('You are Ada.')])
    const chat = defineAgent({
      name: 'chat',
      instructions: 'Be brief.',
      model,
      budget: { maxSteps: 1 },
    })
    const conversation = { store, id: 'conv-1' }

    const first = await eventsOf(chat.run('I am Ada.', { conversation }))
    await chat.run('Who am I?', { conversation }).result

    expect(requests[1]?.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      text('user', 'I am Ada.'),
      text('assistant', 'Hello Ada.'),
      text('user', 'Who am I?'),
    ])
    const runId = first[0]?.type === 'run.started' ? first[0].runId : ''
    expect(conversations.get('conv-1')?.[0]).toEqual({
      runId,
      input: 'I am Ada.',
      output: 'Hello Ada.',
    })
    expect(conversations.get('conv-1')).toHaveLength(2)
    // Without `last`, a run loads the last 10 exchanges.
    expect(loads).toEqual([
      { id: 'conv-1', last: 10 },
      { id: 'conv-1', last: 10 },
    ])
  })

  it('given a long conversation and last: 2, when a run starts, then only the last two exchanges are sent, and an output that is not a string is sent back as its JSON text', async () => {
    const { store, conversations } = memoryStore()
    conversations.set('conv-2', [
      { runId: 'r1', input: 'Q1', output: 'A1' },
      { runId: 'r2', input: 'Q2', output: 'A2' },
      { runId: 'r3', input: 'Card?', output: { title: 'Ada', year: 1843 } },
    ])
    const { model, requests } = scriptedModel([say('Noted.')])
    const chat = defineAgent({ name: 'chat', model, budget: { maxSteps: 1 } })

    await chat.run('Next?', { conversation: { store, id: 'conv-2', last: 2 } }).result

    expect(requests[0]?.messages).toEqual([
      text('user', 'Q2'),
      text('assistant', 'A2'),
      text('user', 'Card?'),
      text('assistant', '{"title":"Ada","year":1843}'),
      text('user', 'Next?'),
    ])
  })

  it('given an output schema that transforms the answer, when the run ends, then the store holds the JSON the model sent, not the transformed value', async () => {
    const asDate: StandardSchemaV1<unknown, Date> = {
      '~standard': {
        version: 1,
        vendor: 'example',
        validate: (value) =>
          typeof value === 'object' &&
          value !== null &&
          'at' in value &&
          typeof value.at === 'string'
            ? { value: new Date(value.at) }
            : { issues: [{ message: 'not a date' }] },
      },
    }
    const { store, conversations } = memoryStore()
    const { model } = scriptedModel([say('{"at":"2026-12-24T19:00:00.000Z"}')])
    const planner = defineAgent({
      name: 'planner',
      model,
      output: { schema: { type: 'object' }, validate: asDate },
      budget: { maxSteps: 1 },
    })

    const result = await planner.run('When is dinner?', { conversation: { store, id: 'conv-3' } })
      .result

    expect(result.output).toBeInstanceOf(Date)
    expect(conversations.get('conv-3')?.[0]?.output).toEqual({ at: '2026-12-24T19:00:00.000Z' })
  })

  it('given runs that do not end with an answer, when they finish, then nothing is appended: only an answer becomes history', async () => {
    const { store, conversations } = memoryStore()
    const chat = (turns: readonly (readonly ModelStreamPart[])[]) =>
      defineAgent({
        name: 'chat',
        model: scriptedModel(turns).model,
        budget: { maxSteps: 1, maxInputTokens: 1000 },
      })
    const leave = new AbortController()
    leave.abort()
    const conversation = { store, id: 'conv-4' }

    await chat([]).run('fails', { conversation }).result
    await chat([say('never')]).run('aborted', { conversation, signal: leave.signal }).result
    await chat([say('never')]).run('x'.repeat(2000), { conversation }).result

    expect(conversations.get('conv-4')).toBeUndefined()
  })

  it('given a store that rejects its load or its append, when a run starts or ends, then the run ends with run.error conversation_failed: the answer counts only once it is stored', async () => {
    const failedLoad = scriptedModel([say('never sent')])
    const loading = await eventsOf(
      defineAgent({ name: 'chat', model: failedLoad.model, budget: { maxSteps: 1 } }).run('Q', {
        conversation: { store: memoryStore({ fail: 'load' }).store, id: 'conv-5' },
      }),
    )
    expect(loading.at(-1)).toEqual({
      type: 'run.error',
      error: { name: 'LugosError', message: 'the database is down', code: 'conversation_failed' },
    })
    expect(failedLoad.requests).toHaveLength(0)

    const appending = await eventsOf(
      defineAgent({
        name: 'chat',
        model: scriptedModel([say('Lost.')]).model,
        budget: { maxSteps: 1 },
      }).run('Q', {
        conversation: { store: memoryStore({ fail: 'append' }).store, id: 'conv-5' },
      }),
    )
    expect(appending.at(-1)).toMatchObject({
      type: 'run.error',
      error: { code: 'conversation_failed' },
    })
    expect(appending.some((event) => event.type === 'run.finished')).toBe(false)
  })

  it('given a new run without a conversation id, a last that is not a positive integer, or a resume under another id, when run is called, then it throws LugosConfigError and the store is not called', async () => {
    const { store, loads } = memoryStore()
    const ask: Tool = {
      name: 'ask',
      description: 'Ask the user.',
      inputSchema: { type: 'object' },
      effect: 'read',
      needsApproval: true,
      execute: () => 'asked',
    }
    const { model } = scriptedModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'ask', input: '{}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 1, outputTokens: 1 },
        },
      ],
    ])
    const chat = defineAgent({ name: 'chat', model, tools: [ask], budget: { maxSteps: 2 } })

    expect(() => chat.run('Q', { conversation: { store } })).toThrow(LugosConfigError)
    expect(() => chat.run('Q', { conversation: { store, id: '' } })).toThrow(LugosConfigError)
    for (const last of [0, -1, 2.5]) {
      expect(() => chat.run('Q', { conversation: { store, id: 'conv-6', last } })).toThrow(
        LugosConfigError,
      )
    }
    expect(loads).toEqual([])

    const paused = await chat.run('Q', { conversation: { store, id: 'conv-6' } }).result
    const resume: SerializedRunState = JSON.parse(JSON.stringify(paused.state))
    const approvals: Approvals = { [resume.approvals[0]?.requestId ?? '']: { answer: 'approved' } }
    expect(() =>
      chat.run(undefined, { resume, approvals, conversation: { store, id: 'conv-7' } }),
    ).toThrow(LugosConfigError)
  })
})
