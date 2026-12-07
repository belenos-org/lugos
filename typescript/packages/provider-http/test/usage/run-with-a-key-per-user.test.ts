// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: let each end user bring their own key, or tell the endpoint which end user a model
// call is for, in a shared agent. Build a model for the run with the same model id and that
// user's credentials or body fields, and pass it as `RunOptions.model`: they live only in your
// closure and never reach events, results or run state. Guide: docs/guides/provider-http.md, "A
// key per user"; the package README, "Body fields and caller identity".
import { type AgentEvent, defineAgent, LugosConfigError } from '@lugos/core'
import { type Fetch, httpProvider, type ModelOptions } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

type Sent = {
  readonly authorization: string | null
  readonly tenant: string | null
  readonly body: string
}

/** An endpoint that echoes nothing but answers "Done." and records each request. */
function endpoint() {
  const sent: Sent[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    sent.push({
      authorization: request.headers.get('authorization'),
      tenant: request.headers.get('x-end-user'),
      body: await request.text(),
    })
    const done = { choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }] }
    return new Response(`data: ${JSON.stringify(done)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return { fetch, sent }
}

// Your per-user stores. Fake values: the test checks they never leak.
const keys = new Map([
  ['user-1', 'sentinel-key-of-user-1'],
  ['user-2', 'sentinel-key-of-user-2'],
])
const hashOf = (userId: string) => `hash-of-${userId}`

describe('run with a key per user', () => {
  it('given one agent and two concurrent runs with per-run models carrying each user’s key, when both run, then each request carries its user’s key over the application key, and no key appears in any event or result', async () => {
    const { fetch, sent } = endpoint()
    const provider = httpProvider({
      baseURL: 'https://inference.example.com/v1',
      apiKey: () => 'application-key',
      fetch,
    })
    const agent = defineAgent({
      name: 'assistant',
      model: provider.chat('support-model'),
      budget: { maxSteps: 2 },
    })
    const forUser = (userId: string, question: string) =>
      agent.run(question, {
        model: provider.chat('support-model', { apiKey: async () => keys.get(userId) ?? '' }),
      })

    const first = forUser('user-1', 'First question')
    const second = forUser('user-2', 'Second question')
    const collect = async (run: AsyncIterable<AgentEvent>) => {
      const events: AgentEvent[] = []
      for await (const event of run) events.push(event)
      return events
    }
    const events = await Promise.all([collect(first), collect(second)])
    const results = await Promise.all([first.result, second.result])

    expect(results.map((result) => result.output)).toEqual(['Done.', 'Done.'])
    const keyFor = (question: string) =>
      sent.filter(({ body }) => body.includes(question)).map(({ authorization }) => authorization)
    expect(keyFor('First question')).toEqual(['Bearer sentinel-key-of-user-1'])
    expect(keyFor('Second question')).toEqual(['Bearer sentinel-key-of-user-2'])
    expect(JSON.stringify([events, results])).not.toContain('sentinel')
  })

  it('given a per-run model whose headers and body carry the user’s hashed id, when the run makes its model call, then the provider’s body fields are kept, the run’s own win, and the next run carries its own id only', async () => {
    const { fetch, sent } = endpoint()
    const provider = httpProvider({
      baseURL: 'https://inference.example.com/v1',
      body: { metadata: { app: 'support-desk' }, safety_identifier: 'application' },
      fetch,
    })
    const agent = defineAgent({ name: 'desk', model: provider.chat('m'), budget: { maxSteps: 2 } })
    const identityOf = (userId: string): ModelOptions => ({
      headers: { 'x-end-user': hashOf(userId) },
      body: () => ({ safety_identifier: hashOf(userId) }),
    })

    await agent.run('Hi', { model: provider.chat('m', identityOf('user-1')) }).result
    await agent.run('Hi', { model: provider.chat('m', identityOf('user-2')) }).result

    expect(sent.map(({ tenant }) => tenant)).toEqual(['hash-of-user-1', 'hash-of-user-2'])
    expect(sent.map(({ body }) => JSON.parse(body))).toMatchObject([
      { metadata: { app: 'support-desk' }, safety_identifier: 'hash-of-user-1' },
      { metadata: { app: 'support-desk' }, safety_identifier: 'hash-of-user-2' },
    ])
  })

  it('given a per-run model with another id than the agent’s, when the run starts, then it throws LugosConfigError', () => {
    const provider = httpProvider({ baseURL: 'https://inference.example.com/v1' })
    const agent = defineAgent({
      name: 'assistant',
      model: provider.chat('support-model'),
      budget: { maxSteps: 2 },
    })
    const other = httpProvider({ baseURL: 'https://inference.example.com/v1', name: 'other' })

    expect(() => agent.run('Hi', { model: other.chat('support-model') })).toThrow(LugosConfigError)
  })
})
