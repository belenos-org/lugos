// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: test an agent that remembers earlier runs of a conversation, with
// memoryConversationStore as the store. A durable store is the application's; the contract it
// must pass is in check-a-conversation-store-with-the-contract.test.ts.
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

describe('keep a conversation in memory', () => {
  it('given an agent and a memoryConversationStore, when two runs share a conversation id, then the second model call starts with the first exchange, and the store holds both', async () => {
    const model = fakeModel([
      [
        { type: 'text-delta', delta: 'Hello Ana.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
      [
        { type: 'text-delta', delta: 'You are Ana.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const agent = defineAgent({
      name: 'host',
      model,
      budget: { maxSteps: 1 },
      clock: fixedClock(0),
      ids: sequentialIds('run-'),
    })
    const store = memoryConversationStore()
    const conversation = { store, id: 'ana/thread-1' }

    await agent.run('I am Ana.', { conversation }).result
    const second = await agent.run('Who am I?', { conversation }).result

    expect(second.output).toBe('You are Ana.')
    expect(model.requests[1]?.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'I am Ana.' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello Ana.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Who am I?' }] },
    ])
    expect((await store.load('ana/thread-1', { last: 10 })).map((e) => e.output)).toEqual([
      'Hello Ana.',
      'You are Ana.',
    ])
  })

  it('given a memoryConversationStore, when exchanges are appended and loaded, then load returns the last `last` in append order, ids are isolated, an unknown id gives [], and a repeated runId stores nothing', async () => {
    const store = memoryConversationStore()
    await store.append('ana/thread-1', { runId: 'run-1', input: 'Hi', output: 'Hello.' })
    await store.append('ana/thread-1', { runId: 'run-2', input: 'Score?', output: { score: 3 } })
    await store.append('bob/thread-1', { runId: 'run-3', input: 'Yo', output: 'Hey.' })
    await store.append('ana/thread-1', { runId: 'run-4', input: 'Bye', output: 'Bye.' })
    // A commit retried after a crash appends the same runId again: the first exchange is kept.
    await store.append('ana/thread-1', { runId: 'run-2', input: 'Score?', output: 'retry' })

    expect(await store.load('ana/thread-1', { last: 2 })).toEqual([
      { runId: 'run-2', input: 'Score?', output: { score: 3 } },
      { runId: 'run-4', input: 'Bye', output: 'Bye.' },
    ])
    expect((await store.load('ana/thread-1', { last: 10 })).map((e) => e.runId)).toEqual([
      'run-1',
      'run-2',
      'run-4',
    ])
    expect(await store.load('bob/thread-1', { last: 10 })).toEqual([
      { runId: 'run-3', input: 'Yo', output: 'Hey.' },
    ])
    expect(await store.load('eve/thread-1', { last: 10 })).toEqual([])
  })
})
