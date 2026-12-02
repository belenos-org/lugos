// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: connect to a remote A2A agent and get one tool for it.
// Guide: docs/guides/a2a.md, "The steps" (steps 2 and 3). `connectA2a` reads the agent's card
// once, at `<url>/.well-known/agent-card.json`, and resolves with `{ tool, card }`. The remote
// agent here is a function answering `Request`s in process; an application passes its platform's
// `fetch` and the agent's real URL.
import {
  type A2aCardInfo,
  type A2aConnection,
  type A2aOptions,
  connectA2a,
  type Fetch,
} from '@lugos/a2a'
import { LugosConfigError, LugosError, type Tool } from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

// The card a remote agent publishes. Its name is free text, so the tool needs a name of its own.
const weatherCard = {
  name: 'Weather Agent',
  description: 'Answers questions about the weather.',
  version: '1.2.0',
  supportedInterfaces: [
    {
      url: 'http://agents.test/weather/a2a',
      protocolBinding: 'JSONRPC',
      protocolVersion: '1.0.1', // a patch version of A2A 1.0 is accepted
    },
  ],
  skills: [
    { id: 'forecast', name: 'Forecast', description: 'Gives the forecast for a city.' },
    { id: 'alerts', name: 'Alerts', description: 'Lists the weather alerts of a region.' },
  ],
}

/** A `fetch` that serves `card` at any GET and records the URLs it was asked for. */
function serving(card: unknown): { fetch: Fetch; asked: string[] } {
  const asked: string[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    asked.push(`${request.method} ${request.url}`)
    return Response.json(card)
  }
  return { fetch, asked }
}

/** The error `promise` rejects with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('expected connectA2a to reject'),
    (error: unknown) => error,
  )
}

describe('connect to a remote agent', () => {
  it('given an agent served under a path, when connectA2a connects with a name, then the card is read once under that path and the connection holds one external tool describing the agent and its skills', async () => {
    const remote = serving(weatherCard)
    const options: A2aOptions = {
      url: 'http://agents.test/weather', // no trailing slash: the card is still read under it
      fetch: remote.fetch,
      name: 'weather',
    }
    const connection: A2aConnection = await connectA2a(options)

    expect(remote.asked).toEqual(['GET http://agents.test/weather/.well-known/agent-card.json'])
    const card: A2aCardInfo = connection.card
    expect(card).toEqual({
      name: 'Weather Agent',
      description: 'Answers questions about the weather.',
      version: '1.2.0',
      endpoint: { url: 'http://agents.test/weather/a2a', protocolVersion: '1.0.1' },
      skills: [
        { name: 'Forecast', description: 'Gives the forecast for a city.' },
        { name: 'Alerts', description: 'Lists the weather alerts of a region.' },
      ],
    })

    const { tool } = connection
    expect(tool.name).toBe('weather')
    expect(tool.description).toBe(
      [
        'Answers questions about the weather.',
        'Skills:',
        '- Forecast: Gives the forecast for a city.',
        '- Alerts: Lists the weather alerts of a region.',
      ].join('\n'),
    )
    // The model sends one string; A2A skills have no input schema of their own.
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      properties: { message: { type: 'string' } },
      required: ['message'],
    })
    // A2A declares no effect: the tool is external, the strictest effect, until you say otherwise.
    expect(tool.effect).toBe('external')
    expectTypeOf(tool).toEqualTypeOf<Tool>()
    expectTypeOf<A2aOptions['fetch']>().toEqualTypeOf<Fetch>()
  })

  it('given a card whose name is free text, when connectA2a connects without a name or with a name a model cannot call, then it rejects with LugosConfigError naming that name', async () => {
    const remote = serving(weatherCard)
    const url = 'http://agents.test/weather'

    const unnamed = await rejection(connectA2a({ url, fetch: remote.fetch }))
    expect(unnamed).toBeInstanceOf(LugosConfigError)
    expect(String(unnamed)).toContain('Weather Agent')

    const dotted = await rejection(connectA2a({ url, fetch: remote.fetch, name: 'weather.agent' }))
    expect(dotted).toBeInstanceOf(LugosConfigError)
    expect(String(dotted)).toContain('weather.agent')
  })

  it('given a card that cannot be read or offers no JSON-RPC interface at A2A 1.0, when connectA2a connects, then it rejects with LugosError code a2a_unavailable', async () => {
    const withInterface = (entry: object) => ({ name: 'weather', supportedInterfaces: [entry] })
    const unusable: Record<string, Fetch> = {
      'a 404': async () => new Response('Not Found', { status: 404 }),
      'a fetch that rejects': async () => {
        throw new TypeError('fetch failed: getaddrinfo ENOTFOUND agents.test')
      },
      'an HTTP+JSON interface only': serving(
        withInterface({
          url: 'http://agents.test/rest',
          protocolBinding: 'HTTP+JSON',
          protocolVersion: '1.0',
        }),
      ).fetch,
      'a JSON-RPC interface at 0.3': serving(
        withInterface({
          url: 'http://agents.test/a2a',
          protocolBinding: 'JSONRPC',
          protocolVersion: '0.3',
        }),
      ).fetch,
      'a relative interface URL': serving(
        withInterface({ url: '/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }),
      ).fetch,
    }
    for (const [label, fetch] of Object.entries(unusable)) {
      const error = await rejection(connectA2a({ url: 'http://agents.test', fetch }))
      expect(error, label).toBeInstanceOf(LugosError)
      expect(error, label).toMatchObject({ code: 'a2a_unavailable' })
    }
  })

  it('given invalid options, when connectA2a is called, then it rejects with LugosConfigError before any request', async () => {
    const remote = serving(weatherCard)
    const url = 'http://agents.test/weather'
    // One tool call may ask for input at most maxRounds times: it must be a positive integer.
    const zero = await rejection(connectA2a({ url, fetch: remote.fetch, maxRounds: 0 }))
    expect(zero).toBeInstanceOf(LugosConfigError)
    const relative = await rejection(connectA2a({ url: 'agents.test', fetch: remote.fetch }))
    expect(relative).toBeInstanceOf(LugosConfigError)
    expect(remote.asked).toEqual([])
  })
})
