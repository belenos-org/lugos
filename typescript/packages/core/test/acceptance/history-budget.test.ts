// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A loaded conversation history counts toward maxInputTokens (P9; review of 11 Dec, tests-ts-01).
import { describe, expect, it } from 'vitest'
import type { AgentEvent, Message } from '../../src/index.ts'
import { defineAgent, requestByteLength } from '../../src/index.ts'
import { conversationStore } from '../support/conversation-store.ts'
import { fixedClock, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const text = (role: 'user' | 'assistant', value: string): Message =>
  role === 'user'
    ? { role, content: [{ type: 'text', text: value }] }
    : { role, content: [{ type: 'text', text: value }] }

/** The input bound of a request holding `messages`, with no tools and a text answer. */
const inputBound = (messages: readonly Message[]) =>
  requestByteLength({ messages, tools: [], toolChoice: 'auto', responseFormat: { type: 'text' } })

describe('history and the input budget', () => {
  it('FR-B2: given a conversation whose loaded history makes the request exceed maxInputTokens while the new input alone fits, when the step starts, then the history counts: maxInputTokens equal to requestByteLength of the request with its history calls the model, and one below ends the run with budget without calling the model', async () => {
    const exchange = { runId: 'r0', input: 'Remember this.', output: 'x'.repeat(500) }
    const withHistory = inputBound([
      text('user', exchange.input),
      text('assistant', exchange.output),
      text('user', 'Go'),
    ])
    expect(inputBound([text('user', 'Go')])).toBeLessThan(withHistory - 500)
    const run = async (maxInputTokens: number) => {
      const store = conversationStore()
      store.exchanges.set('c1', [exchange])
      const model = scriptedModel([textTurn(['ok'], 10, 1)])
      const budget = { maxSteps: 1, maxInputTokens }
      const agent = defineAgent({
        name: 'a',
        model,
        budget,
        clock: fixedClock(),
        ids: sequentialIds(),
      })
      const events = await collect(agent.run('Go', { conversation: { store, id: 'c1' } }))
      return { model, events }
    }

    const equal = await run(withHistory)
    expect(equal.model.requests.map((request) => request.messages)).toEqual([
      [text('user', exchange.input), text('assistant', exchange.output), text('user', 'Go')],
    ])
    expect(equal.events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'ok' })

    const below = await run(withHistory - 1)
    expect(below.model.requests).toHaveLength(0)
    expect(below.events).toEqual([
      { type: 'run.started', runId: 'id-1', agent: 'a', model: 'test:scripted' },
      { type: 'run.finished', stopReason: 'budget' },
    ])
  })
})
