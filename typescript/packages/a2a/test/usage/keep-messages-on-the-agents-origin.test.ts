// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make sure messages and credentials go only where you allowed.
// Guide: docs/guides/a2a.md, "The steps" (step 2). A card is remote data: its endpoint must be on
// the origin (scheme, host and port) of the URL you gave, unless you list another one in
// `origins`, and no redirect is ever followed, so nothing can carry your messages elsewhere.
import { connectA2a, type Fetch } from '@lugos/a2a'
import { defineAgent, LugosConfigError, LugosError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

/** A card whose only JSON-RPC interface is at `endpoint`. */
const cardAt = (endpoint: string) => ({
  name: 'weather',
  supportedInterfaces: [{ url: endpoint, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
})

/** A `fetch` serving `card`, answering `SendMessage` with a completed task, recording requests. */
function serving(card: object) {
  const requests: Request[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.method === 'GET') return Response.json(card)
    const { id }: { id: unknown } = await request.json()
    const task = {
      id: 'task-1',
      contextId: 'context-1',
      status: { state: 'TASK_STATE_COMPLETED' },
      artifacts: [{ artifactId: 'a', parts: [{ text: 'Sunny.' }] }],
    }
    return Response.json({ jsonrpc: '2.0', id, result: { task } })
  }
  return { fetch, requests }
}

describe('keep messages on the agent’s origin', () => {
  it('given cards whose endpoint is on another host, subdomain, scheme or port, one on an origin you listed, and a card answered with a redirect, when connectA2a connects and a run calls the tool, then the unlisted origins are refused with LugosConfigError naming them and nothing is sent there, the message goes to the listed origin, and no redirect is followed', async () => {
    const elsewhere = [
      ['http://weather.test', 'http://elsewhere.test/a2a', 'http://elsewhere.test'],
      // A subdomain is another origin too.
      ['http://weather.test', 'http://api.weather.test/a2a', 'http://api.weather.test'],
      ['https://weather.test', 'http://weather.test/a2a', 'http://weather.test'],
      ['http://weather.test', 'http://weather.test:8080/a2a', 'http://weather.test:8080'],
    ]
    for (const [url = '', endpoint = '', origin = ''] of elsewhere) {
      const remote = serving(cardAt(endpoint))
      const error = await connectA2a({ url, fetch: remote.fetch }).then(
        () => expect.fail(`${endpoint} was accepted`),
        (refused: unknown) => refused,
      )
      expect(error, endpoint).toBeInstanceOf(LugosConfigError)
      expect(String(error), endpoint).toContain(origin)
      expect(remote.requests.map(({ url: at }) => new URL(at).origin)).toEqual([
        new URL(url).origin,
      ])
    }

    // An origin you list in origins is allowed, and the message goes there.
    const remote = serving(cardAt('https://api.weather.test/a2a'))
    const { tool } = await connectA2a({
      url: 'https://weather.test',
      fetch: remote.fetch,
      origins: ['https://api.weather.test'],
    })
    const agent = defineAgent({
      name: 'assistant',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'weather', input: '{"message":"Lyon?"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Sunny.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [tool],
      budget: { maxSteps: 2 },
    })
    expect((await agent.run('Weather in Lyon?').result).stopReason).toBe('end')

    expect(remote.requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET https://weather.test/.well-known/agent-card.json',
      'POST https://api.weather.test/a2a',
    ])
    // Your fetch gets every request with redirect: 'error', the card's included.
    expect(remote.requests.map(({ redirect }) => redirect)).toEqual(['error', 'error'])

    // A card answered with a redirect: refused, and the redirect is not followed.
    const requests: string[] = []
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      requests.push(request.url)
      return new Response(null, {
        status: 307,
        headers: { Location: 'https://elsewhere.test/.well-known/agent-card.json' },
      })
    }
    const error = await connectA2a({ url: 'http://weather.test', fetch }).then(
      () => expect.fail('the redirect was accepted'),
      (refused: unknown) => refused,
    )
    expect(error).toBeInstanceOf(LugosError)
    expect(error).toMatchObject({ code: 'a2a_unavailable' })
    expect(requests).toEqual(['http://weather.test/.well-known/agent-card.json'])
  })
})
