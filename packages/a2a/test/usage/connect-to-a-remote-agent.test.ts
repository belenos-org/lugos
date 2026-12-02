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
    { url: 'http://agent.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
  skills: [
    { id: 'forecast', name: 'Forecast', description: 'Gives the forecast for a city.' },
    { id: 'alerts', name: 'Alerts', description: 'Lists the weather alerts of a region.' },
  ],
}

/** One request as the remote agent received it. */
type Received = { readonly method: string; readonly url: string; readonly headers: Headers }

/** A `fetch` that serves `card` at any GET and records each request it received. */
function serving(card: unknown): { fetch: Fetch; received: Received[] } {
  const received: Received[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    received.push({ method: request.method, url: request.url, headers: request.headers })
    return Response.json(card)
  }
  return { fetch, received }
}

/** The error `promise` rejects with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('expected connectA2a to reject'),
    (error: unknown) => error,
  )
}

describe('connect to a remote agent', () => {
  it('FR-A2A1: given the server, whose card has name Weather Agent, a description, two skills and one JSONRPC interface at protocol version 1.0 on its own origin, and another server whose card is named weather_agent, served under a path, when connectA2a({ url: http://agent.test, fetch, headers, name: weather }), the same without name, with name a.b, and connectA2a({ url: http://agent.test/agents/weather, ... }) on the second server without name, then the first resolves with { tool, card }: tool.name weather, tool.description the card’s description followed by each skill’s name and description, inputSchema deep-equal to ADR 0011, section 7’s, effect external, no idempotent, no validate; card holds the card’s name, description, version, the selected endpoint and the skills; the recorded requests are one GET of /.well-known/agent-card.json carrying the headers callback’s values and A2A-Version: 1.0, the callback read once; without name and with a.b it rejects with LugosConfigError naming the name; the second reads its card at http://agent.test/agents/weather/.well-known/agent-card.json and resolves with a tool named weather_agent', async () => {
    const remote = serving(weatherCard)
    let reads = 0
    const options: A2aOptions = {
      url: 'http://agent.test',
      fetch: remote.fetch,
      // Credentials: read at each request, the card's included.
      headers: () => {
        reads += 1
        return { Authorization: 'Bearer test-token', 'X-Tenant-Hint': 'blue' }
      },
      name: 'weather',
    }
    const connection: A2aConnection = await connectA2a(options)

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
    // The model sends one string and nothing else; A2A skills have no input schema of their own.
    expect(tool.inputSchema).toEqual({
      type: 'object',
      properties: {
        message: { type: 'string', description: 'The message to send to the remote agent' },
      },
      required: ['message'],
      additionalProperties: false,
    })
    // A2A declares no effect: the tool is external, the strictest effect, and not idempotent.
    expect(tool.effect).toBe('external')
    expect(tool).not.toHaveProperty('idempotent')
    // The remote agent checks the message itself: there is no validate.
    expect(tool).not.toHaveProperty('validate')
    expectTypeOf(tool).toEqualTypeOf<Tool>()
    expectTypeOf<A2aOptions['fetch']>().toEqualTypeOf<Fetch>()

    const card: A2aCardInfo = connection.card
    expect(card).toEqual({
      name: 'Weather Agent',
      description: 'Answers questions about the weather.',
      version: '1.2.0',
      endpoint: { url: 'http://agent.test/a2a', protocolVersion: '1.0' },
      skills: [
        { name: 'Forecast', description: 'Gives the forecast for a city.' },
        { name: 'Alerts', description: 'Lists the weather alerts of a region.' },
      ],
    })

    // One request: the card, with your headers and the A2A version; the callback read once.
    expect(remote.received.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET http://agent.test/.well-known/agent-card.json',
    ])
    const [cardRequest] = remote.received
    expect(cardRequest?.headers.get('Authorization')).toBe('Bearer test-token')
    expect(cardRequest?.headers.get('X-Tenant-Hint')).toBe('blue')
    expect(cardRequest?.headers.get('A2A-Version')).toBe('1.0')
    expect(reads).toBe(1)

    // A free-text card name needs the name option; lugos never rewrites a name.
    const unnamed = await rejection(connectA2a({ url: 'http://agent.test', fetch: remote.fetch }))
    expect(unnamed).toBeInstanceOf(LugosConfigError)
    expect(String(unnamed)).toContain('Weather Agent')
    const dotted = await rejection(
      connectA2a({ url: 'http://agent.test', fetch: remote.fetch, name: 'a.b' }),
    )
    expect(dotted).toBeInstanceOf(LugosConfigError)
    expect(String(dotted)).toContain('a.b')

    // An agent under a path, whose card name is a valid tool name: no name option needed.
    const pathed = serving({
      ...weatherCard,
      name: 'weather_agent',
      supportedInterfaces: [
        {
          url: 'http://agent.test/agents/weather/a2a',
          protocolBinding: 'JSONRPC',
          protocolVersion: '1.0',
        },
      ],
    })
    const second = await connectA2a({
      url: 'http://agent.test/agents/weather', // no trailing slash: the card is still read under it
      fetch: pathed.fetch,
    })
    expect(pathed.received.map(({ url }) => url)).toEqual([
      'http://agent.test/agents/weather/.well-known/agent-card.json',
    ])
    expect(second.tool.name).toBe('weather_agent')
  })

  it('given a card with several interfaces, no description, a skill with an empty name and one without a description, when connectA2a connects with a URL object, then the first JSON-RPC 1.0 interface is selected, the empty-named skill is skipped, and the other is listed by name alone', async () => {
    const remote = serving({
      name: 'weather',
      supportedInterfaces: [
        { url: 'http://agent.test/rest', protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' },
        {
          url: 'http://agent.test/a2a',
          protocolBinding: 'JSONRPC',
          protocolVersion: '1.0.1', // a patch version of A2A 1.0 is accepted
          tenant: 'team-blue',
        },
        { url: 'http://agent.test/a2a-backup', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      ],
      skills: [
        { id: 'forecast', name: 'Forecast', description: 'Gives the forecast for a city.' },
        { id: 'hidden', name: '', description: 'A skill the model never sees.' },
        { id: 'alerts', name: 'Alerts' },
      ],
    })
    const { tool, card } = await connectA2a({
      url: new URL('http://agent.test'),
      fetch: remote.fetch,
    })
    expect(card.endpoint).toEqual({
      url: 'http://agent.test/a2a',
      protocolVersion: '1.0.1',
      tenant: 'team-blue',
    })
    expect(card.skills).toEqual([
      { name: 'Forecast', description: 'Gives the forecast for a city.' },
      { name: 'Alerts' },
    ])
    expect(tool.description).toBe(
      ['Skills:', '- Forecast: Gives the forecast for a city.', '- Alerts'].join('\n'),
    )
  })

  it('given a card that cannot be read or offers no JSON-RPC interface at A2A 1.0, when connectA2a connects, then it rejects with LugosError code a2a_unavailable', async () => {
    const withInterface = (entry: object) => ({ name: 'weather', supportedInterfaces: [entry] })
    const unusable: Record<string, Fetch> = {
      'a 404': async () => new Response('Not Found', { status: 404 }),
      'a fetch that rejects': async () => {
        throw new TypeError('fetch failed: getaddrinfo ENOTFOUND agent.test')
      },
      'an HTTP+JSON interface only': serving(
        withInterface({
          url: 'http://agent.test/rest',
          protocolBinding: 'HTTP+JSON',
          protocolVersion: '1.0',
        }),
      ).fetch,
      'a JSON-RPC interface at 0.3': serving(
        withInterface({
          url: 'http://agent.test/a2a',
          protocolBinding: 'JSONRPC',
          protocolVersion: '0.3',
        }),
      ).fetch,
      'a relative interface URL': serving(
        withInterface({ url: '/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }),
      ).fetch,
    }
    for (const [label, fetch] of Object.entries(unusable)) {
      const error = await rejection(connectA2a({ url: 'http://agent.test', fetch }))
      expect(error, label).toBeInstanceOf(LugosError)
      expect(error, label).toMatchObject({ code: 'a2a_unavailable' })
    }
  })

  it('given invalid options, when connectA2a is called, then it rejects with LugosConfigError before any request', async () => {
    const remote = serving(weatherCard)
    const url = 'http://agent.test'
    const invalid = {
      // One tool call may ask for input at most maxRounds times: a positive integer.
      'maxRounds: 0': connectA2a({ url, fetch: remote.fetch, name: 'weather', maxRounds: 0 }),
      'a URL that is not absolute': connectA2a({ url: 'agent.test', fetch: remote.fetch }),
      // An origin is scheme://host:port, without a path.
      'an origins entry with a path': connectA2a({
        url,
        fetch: remote.fetch,
        name: 'weather',
        origins: ['https://api.agent.test/a2a'],
      }),
      // @ts-expect-error: fetch is required, the only way out to the network
      'no fetch': connectA2a({ url, name: 'weather' }),
    }
    for (const [label, refused] of Object.entries(invalid)) {
      expect(await rejection(refused), label).toBeInstanceOf(LugosConfigError)
    }
    expect(remote.received).toEqual([])
  })
})
