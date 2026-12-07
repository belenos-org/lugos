// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The in-process A2A server of the M7 tests (M7 specification, criteria preamble; ADR 0011,
// section 11): the SDK's `DefaultRequestHandler`, `InMemoryTaskStore` and
// `JsonRpcTransportHandler` behind a test-only `Request => Response` adapter, with no socket.
// The adapter is lugos's code, not the SDK's: it follows the SDK's own Express glue
// (`jsonRpcHandler` and `agentCardHandler`, dist/server/express/index.js) step by step, for
// blocking JSON-RPC only: content type, call context, version check, JSON reply.
import { A2A_VERSION_HEADER, AGENT_CARD_PATH, AgentCard, Extensions } from '@a2a-js/sdk'
import { ContentTypeNotSupportedError } from '@a2a-js/sdk/errors'
import {
  type AgentExecutor,
  DefaultRequestHandler,
  defaultServerCallContextBuilder,
  InMemoryTaskStore,
  JsonRpcTransportHandler,
  UnauthenticatedUser,
  validateVersion,
} from '@a2a-js/sdk/server'

/** A JSON object, as the tests write cards and payloads. */
export type JsonObject = Readonly<Record<string, unknown>>

/** What the test `fetch` calls: a server, or a hand-written wire fixture. */
export type Handler = (request: Request) => Promise<Response>

/** The agent's base URL; `.test` never resolves, and nothing but a handler answers it. */
export const AGENT_URL = 'http://agent.test'

/** Where the card is read, for the base URL `AGENT_URL`. */
export const CARD_URL = `${AGENT_URL}/${AGENT_CARD_PATH}`

/** The JSON-RPC endpoint the default card declares. */
export const RPC_URL = `${AGENT_URL}/a2a`

/** A status timestamp fixed for every test, so that nothing depends on the clock. */
export const TIMESTAMP = '2026-12-02T10:00:00Z'

export const isRecord = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** One `AgentInterface` of a card. */
export const jsonRpcInterface = (
  url = RPC_URL,
  protocolVersion = '1.0',
  extra: JsonObject = {},
): JsonObject => ({ url, protocolBinding: 'JSONRPC', protocolVersion, ...extra })

/**
 * The test agent's card (FR-A2A1): named `Weather Agent`, with a description, two skills and
 * one JSON-RPC interface at 1.0 on its own origin. `overrides` replaces top-level fields.
 */
export const agentCard = (overrides: JsonObject = {}): JsonObject => ({
  name: 'Weather Agent',
  description: 'Answers questions about the weather.',
  version: '1.2.0',
  supportedInterfaces: [jsonRpcInterface()],
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain', 'application/json'],
  skills: [
    {
      id: 'forecast',
      name: 'Forecast',
      description: 'Gives the forecast for a city.',
      tags: ['weather'],
    },
    {
      id: 'alerts',
      name: 'Alerts',
      description: 'Lists the weather alerts of a region.',
      tags: ['weather'],
    },
  ],
  ...overrides,
})

/** The interface URLs a card declares, as strings. */
function interfaceUrls(card: JsonObject): Set<string> {
  const interfaces = Array.isArray(card.supportedInterfaces) ? card.supportedInterfaces : []
  return new Set(
    interfaces.flatMap((entry: unknown) =>
      isRecord(entry) && typeof entry.url === 'string' ? [new URL(entry.url).href] : [],
    ),
  )
}

/** The path the card is served at, under `base` (ADR 0011, section 7). */
export function cardUrl(base: string): string {
  const url = new URL(base)
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`
  return new URL(AGENT_CARD_PATH, url).href
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export type ServerOptions = {
  /** The card served at the well-known path, as JSON. */
  readonly card: JsonObject
  /**
   * The card the SDK's handler is built on, when it must differ from the served one: VER-CLIENT-002
   * serves `1.0.1` while the SDK server, which matches versions exactly, is built on `1.0`
   * (ADR 0011, section 11; the adaptation listed in the conformance fixture).
   */
  readonly handlerCard?: JsonObject
  readonly executor: AgentExecutor
  /** The agent's base URL, under which the card is served; `AGENT_URL` by default. */
  readonly base?: string
}

/** The SDK's server pieces behind a `Request => Response` function. */
export function a2aServer(options: ServerOptions): Handler {
  const served = AgentCard.toJSON(AgentCard.fromJSON(options.card))
  const requestHandler = new DefaultRequestHandler(
    AgentCard.fromJSON(options.handlerCard ?? options.card),
    new InMemoryTaskStore(),
    options.executor,
  )
  const transport = new JsonRpcTransportHandler(requestHandler)
  const card = cardUrl(options.base ?? AGENT_URL)
  const endpoints = interfaceUrls(options.card)

  return async (request) => {
    const url = new URL(request.url)
    url.search = ''
    if (request.method === 'GET' && url.href === card) return json(200, served)
    if (request.method !== 'POST' || !endpoints.has(url.href)) {
      return new Response('Not Found', { status: 404 })
    }
    // contentTypeGuard
    const contentType = request.headers.get('content-type')
    const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase()
    if (mediaType !== undefined && mediaType !== 'application/json') {
      const error = new ContentTypeNotSupportedError(`Unsupported Content-Type "${contentType}"`)
      return json(200, {
        jsonrpc: '2.0',
        id: null,
        error: JsonRpcTransportHandler.mapToJSONRPCError(error),
      })
    }
    // express.json() and jsonErrorHandler
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json(200, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Invalid JSON payload.' },
      })
    }
    const id = isRecord(body) ? (body.id ?? null) : null
    try {
      const requestedVersion = request.headers.get(A2A_VERSION_HEADER) || undefined
      const context = defaultServerCallContextBuilder({
        extensions: Extensions.parseServiceParameter(
          request.headers.get('A2A-Extensions') ?? undefined,
        ),
        user: new UnauthenticatedUser(),
        headers: Object.fromEntries(request.headers),
        ...(requestedVersion !== undefined && { requestedVersion }),
      })
      validateVersion(context.requestedVersion, await requestHandler.getAgentCard(), 'JSONRPC')
      if (!isRecord(body)) throw new TypeError('the JSON-RPC body is not an object')
      const result = await transport.handle({ ...body }, context)
      if (Symbol.asyncIterator in result) {
        throw new TypeError('the test server serves blocking JSON-RPC only')
      }
      return json(200, result)
    } catch (error) {
      const mapped = JsonRpcTransportHandler.mapToJSONRPCError(error)
      return json(mapped.code === -32603 ? 500 : 200, { jsonrpc: '2.0', id, error: mapped })
    }
  }
}
