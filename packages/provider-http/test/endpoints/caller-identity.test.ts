// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-ID3 (ADR 0012, sections 4 and 6): two concurrent runs of one agent, each with a per-run
// model whose headers and body carry its own caller identity. A recording fetch answers a tool
// call first and text once the tool result is in the history, and keeps each request.
import type { AgentEvent, Save, SavePort, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { httpProvider } from '../../src/index.ts'

type Sent = { readonly headers: Headers; readonly body: string }

const TOOL_CALL_STREAM = [
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{}"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: [DONE]\n\n',
].join('')
const TEXT_STREAM = [
  'data: {"choices":[{"index":0,"delta":{"content":"Done."},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
].join('')

/** A chat-completions fetch: a tool call until the history holds a tool result, then text. */
function recording() {
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const body = await request.text()
    sent.push({ headers: request.headers, body })
    const answered = JSON.parse(body).messages.some((m: { role: string }) => m.role === 'tool')
    return new Response(answered ? TEXT_STREAM : TOOL_CALL_STREAM, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return { fetch, sent }
}

/** A save port that keeps every serialized state a durable run saves. */
function savePort(): SavePort & { readonly saves: Save[] } {
  const saves: Save[] = []
  return {
    journal: [],
    saves,
    async save(save) {
      saves.push(save)
      return { kind: 'ok' }
    },
  }
}

async function collect(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('FR-ID3 caller identity per run', () => {
  it('FR-ID3: given one provider and two concurrent runs with per-run models whose headers and body carry u1 and u2, when both run to the end, then every request of the first run carries only u1, every request of the second only u2, and no event, RunResult or serialized state holds either', async () => {
    const { fetch, sent } = recording()
    const provider = httpProvider({ baseURL: 'https://h.example.invalid/v1', name: 'p', fetch })
    const lookup: Tool = {
      name: 'lookup',
      description: 'Looks something up.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => 'found',
    }
    const agent = defineAgent({
      name: 'a',
      model: provider.chat('m'),
      tools: [lookup],
      budget: { maxSteps: 3 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const as = (user: string) =>
      provider.chat('m', { headers: { 'x-user': user }, body: { safety_identifier: user } })

    const ports = [savePort(), savePort()] as const
    const first = agent.run('First question.', { model: as('u1'), durable: ports[0] })
    const second = agent.run('Second question.', { model: as('u2'), durable: ports[1] })
    const [firstEvents, secondEvents] = await Promise.all([collect(first), collect(second)])
    const results = await Promise.all([first.result, second.result])
    for (const result of results)
      expect(result).toMatchObject({ stopReason: 'end', output: 'Done.' })

    expect(sent).toHaveLength(4)
    for (const [question, own, other] of [
      ['First question.', 'u1', 'u2'],
      ['Second question.', 'u2', 'u1'],
    ] as const) {
      const requests = sent.filter(({ body }) => body.includes(question))
      expect(requests).toHaveLength(2)
      for (const { headers, body } of requests) {
        expect(headers.get('x-user')).toBe(own)
        expect(JSON.parse(body).safety_identifier).toBe(own)
        expect(body).not.toContain(other)
        expect([...headers.values()].join('\n')).not.toContain(other)
      }
    }

    const states = ports.flatMap(({ saves }) =>
      saves.flatMap((save) => ('state' in save ? [save.state] : [])),
    )
    expect(states.length).toBeGreaterThan(0)
    const serialized = JSON.stringify([firstEvents, secondEvents, results, states])
    expect(serialized).not.toContain('u1')
    expect(serialized).not.toContain('u2')
  })
})
