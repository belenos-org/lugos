// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The connection (ADR 0011, sections 6 and 7): FR-A2A1 and FR-A2A2, against the in-process
// server and hand-written wire fixtures, through the recording test `fetch`.
import { LugosConfigError, LugosError, type ToolResultPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { connectA2a } from '../../src/index.ts'
import { tckExecutor } from '../support/executor.ts'
import { type Recorded, SEND_MESSAGE, testFetch } from '../support/fetch.ts'
import { callTurn, scriptedAgent, textTurn, toolResultsIn } from '../support/runs.ts'
import {
  AGENT_URL,
  a2aServer,
  agentCard,
  CARD_URL,
  type Handler,
  type JsonObject,
  jsonRpcInterface,
} from '../support/server.ts'

/** The error `promise` rejects with; fails when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

/** The in-process server over `card`, served under `base`. */
const serverOf = (card: JsonObject, base = AGENT_URL): Handler =>
  a2aServer({ card, executor: tckExecutor().executor, base })

/** Hand-written wire fixture (ADR 0010, section 6): serves `body` as the card, whatever it is. */
const cardBody =
  (body: unknown): Handler =>
  async () =>
    Response.json(body)

/** The card of `agentCard()` without the field `field`. */
function without(field: string): JsonObject {
  return Object.fromEntries(Object.entries(agentCard()).filter(([key]) => key !== field))
}

/** One run of `tool` with `message`; the tool result the model received. */
async function callOnce(
  tool: Parameters<typeof scriptedAgent>[0][number],
  message: string,
): Promise<readonly ToolResultPart[]> {
  const { agent, model } = scriptedAgent([tool], [callTurn(tool.name, message), textTurn('Done.')])
  const result = await agent.run('Ask the remote agent.').result
  expect(result.stopReason).toBe('end')
  return toolResultsIn(model.requests[1])
}

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    message: { type: 'string', description: 'The message to send to the remote agent' },
  },
  required: ['message'],
  additionalProperties: false,
}

describe('connectA2a', () => {
  it('FR-A2A1: given the server, whose card has name Weather Agent, a description, two skills and one JSONRPC interface at protocol version 1.0 on its own origin, and another server whose card is named weather_agent, served under a path, when connectA2a({ url: http://agent.test, fetch, headers, name: weather }), the same without name, with name a.b, and connectA2a({ url: http://agent.test/agents/weather, ... }) on the second server without name, then the first resolves with { tool, card }: tool.name weather, tool.description the card’s description followed by each skill’s name and description, inputSchema deep-equal to ADR 0011, section 7’s, effect external, no idempotent, no validate; card holds the card’s name, description, version, the selected endpoint and the skills; the recorded requests are one GET of /.well-known/agent-card.json carrying the headers callback’s values and A2A-Version: 1.0, the callback read once; without name and with a.b it rejects with LugosConfigError naming the name; the second reads its card at http://agent.test/agents/weather/.well-known/agent-card.json and resolves with a tool named weather_agent', async () => {
    const wire = testFetch(serverOf(agentCard()))
    let reads = 0
    const headers = () => {
      reads += 1
      return { Authorization: 'Bearer test-token', 'X-Tenant-Hint': 'blue' }
    }
    const { tool, card } = await connectA2a({
      url: AGENT_URL,
      fetch: wire.fetch,
      headers,
      name: 'weather',
    })

    expect(tool.name).toBe('weather')
    expect(tool.description).toBe(
      'Answers questions about the weather.\nSkills:\n- Forecast: Gives the forecast for a city.\n- Alerts: Lists the weather alerts of a region.',
    )
    expect(tool.inputSchema).toEqual(INPUT_SCHEMA)
    expect(tool.effect).toBe('external')
    expect('idempotent' in tool).toBe(false)
    expect('validate' in tool).toBe(false)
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
    expect(wire.requests.map(({ method, url }) => `${method} ${url.href}`)).toEqual([
      `GET ${CARD_URL}`,
    ])
    const [cardRequest] = wire.requests
    expect(cardRequest?.headers.get('Authorization')).toBe('Bearer test-token')
    expect(cardRequest?.headers.get('X-Tenant-Hint')).toBe('blue')
    expect(cardRequest?.headers.get('A2A-Version')).toBe('1.0')
    expect(reads).toBe(1)

    const unnamed = await rejection(connectA2a({ url: AGENT_URL, fetch: wire.fetch }))
    expect(unnamed).toBeInstanceOf(LugosConfigError)
    expect(String(unnamed)).toContain('Weather Agent')
    const dotted = await rejection(connectA2a({ url: AGENT_URL, fetch: wire.fetch, name: 'a.b' }))
    expect(dotted).toBeInstanceOf(LugosConfigError)
    expect(String(dotted)).toContain('a.b')

    const base = 'http://agent.test/agents/weather'
    const second = testFetch(
      serverOf(
        agentCard({
          name: 'weather_agent',
          supportedInterfaces: [jsonRpcInterface(`${base}/a2a`)],
        }),
        base,
      ),
    )
    const pathed = await connectA2a({ url: base, fetch: second.fetch })
    expect(second.requests.map(({ url }) => url.href)).toEqual([
      'http://agent.test/agents/weather/.well-known/agent-card.json',
    ])
    expect(pathed.tool.name).toBe('weather_agent')
  })

  it('FR-A2A2: given cards whose only JSONRPC interface is on another origin (https://elsewhere.test), on http instead of https for an https URL, and on another port; the first with origins: [https://elsewhere.test]; cards with only an HTTP+JSON interface, with a JSONRPC interface at protocol version 0.3, answered with 404 or with a redirect (307) to another origin; cards not valid for lugos (ADR 0011, section 7): a JSON array, a card without name, a card without supportedInterfaces, a selected interface whose url is not absolute; a fetch that rejects; invalid options (url not absolute, no fetch, an origins entry that is not an origin, maxRounds: 0); headers returning A2A-Version and content-type; a connected tool whose headers callback returns a2a-version on its second read, when connectA2a is called, and with origins and the last connection a run calls the tool, then the three cross-origin cards reject with LugosConfigError naming the endpoint’s origin, and no request reaches it; with origins, the connection resolves and the tool call’s SendMessage goes to the listed origin; the unusable and invalid cards, the redirect and the rejecting fetch reject with LugosError code a2a_unavailable; every recorded request, the card’s and every SendMessage included, has redirect: error, and no request follows the redirect; the invalid options reject with LugosConfigError before any request; each reserved header makes connectA2a reject with LugosConfigError naming it, and the later read ends the tool call tool_failed with no SendMessage', async () => {
    const recorded: Recorded[] = []
    const record = (handler: Handler) => {
      const wire = testFetch(handler)
      return { ...wire, recorded: () => recorded.push(...wire.requests) }
    }
    const only = (url: string) => agentCard({ supportedInterfaces: [jsonRpcInterface(url)] })

    // The cross-origin endpoints: refused by name, before any request reaches them.
    const crossOrigin = [
      {
        url: AGENT_URL,
        card: only('https://elsewhere.test/a2a'),
        origin: 'https://elsewhere.test',
      },
      {
        url: 'https://agent.test',
        card: only('http://agent.test/a2a'),
        origin: 'http://agent.test',
      },
      {
        url: AGENT_URL,
        card: only('http://agent.test:8080/a2a'),
        origin: 'http://agent.test:8080',
      },
    ]
    for (const { url, card, origin } of crossOrigin) {
      const wire = record(serverOf(card, url))
      const refused = await rejection(connectA2a({ url, fetch: wire.fetch, name: 'weather' }))
      expect(refused, origin).toBeInstanceOf(LugosConfigError)
      expect(String(refused)).toContain(origin)
      expect(wire.requests.map(({ url: at }) => at.origin)).toEqual([new URL(url).origin])
      wire.recorded()
    }

    // The listed origin: the connection resolves and the message goes there.
    const listed = record(serverOf(only('https://elsewhere.test/a2a')))
    const allowed = await connectA2a({
      url: AGENT_URL,
      fetch: listed.fetch,
      name: 'weather',
      origins: ['https://elsewhere.test'],
    })
    const [result] = await callOnce(allowed.tool, 'tck-complete-task weather')
    expect(result?.kind).toBe('value')
    const sent = listed.requests.filter(({ rpcMethod }) => rpcMethod === SEND_MESSAGE)
    expect(sent.map(({ url }) => url.href)).toEqual(['https://elsewhere.test/a2a'])
    listed.recorded()

    // Unusable and invalid cards, the redirect and a rejecting fetch: a2a_unavailable.
    const unusable: Record<string, Handler> = {
      'HTTP+JSON only': serverOf(
        agentCard({
          supportedInterfaces: [
            { url: `${AGENT_URL}/rest`, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' },
          ],
        }),
      ),
      'JSONRPC 0.3': serverOf(
        agentCard({ supportedInterfaces: [jsonRpcInterface(`${AGENT_URL}/v03`, '0.3')] }),
      ),
      '404': async () => new Response('Not Found', { status: 404 }),
      '307': async () =>
        new Response(null, {
          status: 307,
          headers: { Location: 'https://elsewhere.test/.well-known/agent-card.json' },
        }),
      'a JSON array': cardBody([agentCard()]),
      'no name': cardBody(without('name')),
      'no supportedInterfaces': cardBody(without('supportedInterfaces')),
      'a relative url': cardBody(agentCard({ supportedInterfaces: [jsonRpcInterface('/a2a')] })),
      'a rejecting fetch': async () => {
        throw new TypeError('fetch failed: getaddrinfo ENOTFOUND agent.test')
      },
    }
    for (const [label, handler] of Object.entries(unusable)) {
      const wire = record(handler)
      const failed = await rejection(
        connectA2a({ url: AGENT_URL, fetch: wire.fetch, name: 'weather' }),
      )
      expect(failed, label).toBeInstanceOf(LugosError)
      expect(failed, label).toMatchObject({ code: 'a2a_unavailable' })
      // Nothing follows the redirect, nor any other card.
      expect(
        wire.requests.map(({ method, url }) => `${method} ${url.href}`),
        label,
      ).toEqual([`GET ${CARD_URL}`])
      wire.recorded()
    }

    // Invalid options: refused before any request.
    const quiet = record(serverOf(agentCard()))
    const invalid = [
      connectA2a({ url: 'agent.test', fetch: quiet.fetch, name: 'weather' }),
      // @ts-expect-error: fetch is required, the only way out
      connectA2a({ url: AGENT_URL, name: 'weather' }),
      connectA2a({
        url: AGENT_URL,
        fetch: quiet.fetch,
        name: 'weather',
        origins: ['https://elsewhere.test/a2a'],
      }),
      connectA2a({ url: AGENT_URL, fetch: quiet.fetch, name: 'weather', maxRounds: 0 }),
    ]
    for (const [index, refused] of invalid.entries()) {
      expect(await rejection(refused), String(index)).toBeInstanceOf(LugosConfigError)
    }
    expect(quiet.requests).toEqual([])

    // Reserved headers: refused at connection, and at a later read during a tool call.
    for (const name of ['A2A-Version', 'content-type']) {
      const wire = record(serverOf(agentCard()))
      const headers = () => ({ [name]: 'x' })
      const refused = await rejection(
        connectA2a({ url: AGENT_URL, fetch: wire.fetch, name: 'weather', headers }),
      )
      expect(refused, name).toBeInstanceOf(LugosConfigError)
      expect(String(refused)).toContain(name)
      expect(wire.requests).toEqual([])
    }
    let reads = 0
    const later = record(serverOf(agentCard()))
    const connection = await connectA2a({
      url: AGENT_URL,
      fetch: later.fetch,
      name: 'weather',
      headers: (): Record<string, string> => (++reads === 1 ? {} : { 'a2a-version': '0.3' }),
    })
    const [late] = await callOnce(connection.tool, 'tck-complete-task weather')
    expect(late).toMatchObject({
      kind: 'error',
      output: { code: 'tool_failed', message: expect.stringContaining('a2a-version') },
    })
    expect(later.requests.map(({ method }) => method)).toEqual(['GET'])
    later.recorded()

    // 3 cross-origin cards, the listed origin's card and message, 9 unusable cards, 1 later card.
    expect(recorded).toHaveLength(15)
    expect(recorded.map(({ request }) => request.redirect)).toEqual(recorded.map(() => 'error'))
  })
})
