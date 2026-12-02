// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The connection (ADR 0011, sections 6 to 9): the official client SDK, A2A 1.0 over JSON-RPC,
// through the caller's `fetch` only; the card read once, and the remote agent as one tool.
import { AgentCard, Message, SendMessageRequest, Task } from '@a2a-js/sdk'
import {
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
} from '@a2a-js/sdk/client'
import {
  type Effect,
  type JsonValue,
  LugosConfigError,
  LugosError,
  type Tool,
  type ToolContext,
  toolError,
} from '@lugos/core'
import {
  type A2aCardInfo,
  checkName,
  checkOrigin,
  describe,
  isRecord,
  readCard,
  unavailable,
} from '../domain/card.ts'
import { failed, messageValue, taskOutcome } from '../domain/reply.ts'

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type A2aOptions = {
  /** The agent's base URL: its card is read at `<url>/.well-known/agent-card.json`. */
  readonly url: string | URL
  /** The caller's `fetch`: the only way out to the network. */
  readonly fetch: Fetch
  /** Headers added to every request, the card's included, read at each request (credentials). */
  readonly headers?: () => Readonly<Record<string, string>>
  /** The tool's name. Default: the card's name, which must then be a valid tool name. */
  readonly name?: string
  /** Other origins the card's endpoint may be on. Default: none but the URL's. */
  readonly origins?: readonly string[]
  /** The tool's effect. Default `external`. */
  readonly effect?: Effect
  readonly needsApproval?: Tool['needsApproval']
  /** How many times one tool call may ask for input. Default 10. */
  readonly maxRounds?: number
}

export type A2aConnection = {
  /** One tool for the remote agent. */
  readonly tool: Tool
  /** What the card declares, read once at connection. */
  readonly card: A2aCardInfo
}

/** Headers the SDK sets; a caller's value would contradict them (ADR 0011, section 6). */
const RESERVED = ['a2a-version', 'content-type']

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    message: { type: 'string', description: 'The message to send to the remote agent' },
  },
  required: ['message'],
  additionalProperties: false,
}

const messageOf = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

const isOrigin = (entry: string) => URL.canParse(entry) && new URL(entry).origin === entry

function checkOptions({ url, fetch, origins = [], maxRounds = 10 }: A2aOptions): URL {
  if (!URL.canParse(url)) throw new LugosConfigError(`the A2A agent URL ${String(url)} is invalid`)
  if (typeof fetch !== 'function') throw new LugosConfigError('connectA2a needs the caller’s fetch')
  const bad = origins.find((entry) => !isOrigin(entry))
  if (bad !== undefined)
    throw new LugosConfigError(`origins holds "${bad}", which is not an origin`)
  if (!Number.isInteger(maxRounds) || maxRounds < 1) {
    throw new LugosConfigError(`maxRounds must be a positive integer, not ${maxRounds}`)
  }
  // The card is read under the URL's path, whatever its last segment (ADR 0011, section 7).
  const base = new URL(url)
  if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`
  return base
}

/** The caller's `fetch`, with its `headers` read and checked at each request, and no redirect. */
function wrapped({ fetch, headers }: A2aOptions): Fetch {
  return (input, init) => {
    const request = new Request(input, { ...init, redirect: 'error' })
    for (const [name, value] of Object.entries(headers?.() ?? {})) {
      if (RESERVED.includes(name.toLowerCase())) {
        throw new LugosConfigError(`headers returns ${name}, which lugos sets itself`)
      }
      request.headers.set(name, value)
    }
    return fetch(request)
  }
}

/**
 * Connects to an A2A 1.0 agent over JSON-RPC: reads its card once and returns one tool for it.
 * Rejects with `LugosError` code `a2a_unavailable` when the card cannot be read or is not usable,
 * and with `LugosConfigError` for invalid options, names, headers or an unlisted origin.
 */
export async function connectA2a(options: A2aOptions): Promise<A2aConnection> {
  const base = checkOptions(options)
  const fetchImpl = wrapped(options)
  const cardResolver = new DefaultAgentCardResolver({ fetchImpl })
  let card: A2aCardInfo
  try {
    card = readCard(await cardResolver.resolve(base.href), base.href)
  } catch (error) {
    if (error instanceof LugosError) throw error
    throw unavailable(`the agent card under ${base.href} cannot be read: ${messageOf(error)}`)
  }
  checkOrigin(card.endpoint.url, base, options.origins ?? [])
  const name = checkName(options.name ?? card.name)
  const factory = new ClientFactory({
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
    cardResolver,
  })
  // The SDK gets only the interface lugos checked, so it sends nowhere else.
  const { url, protocolVersion, tenant } = card.endpoint
  const client = await factory.createFromAgentCard(
    AgentCard.fromJSON({
      name: card.name,
      supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion, tenant }],
    }),
  )
  const { maxRounds = 10, effect = 'external', needsApproval } = options

  const execute = async (input: unknown, ctx: ToolContext): Promise<unknown> => {
    if (!isRecord(input) || typeof input.message !== 'string') {
      return toolError('input_invalid', 'the input must be an object with a string message')
    }
    const carry: JsonValue | undefined = ctx.carry
    const answer: JsonValue | undefined = ctx.answer
    const resumed = isRecord(carry) && isRecord(answer)
    const round = resumed && typeof carry.round === 'number' ? carry.round : 0
    const text = resumed && typeof answer.reply === 'string' ? answer.reply : input.message
    const message = {
      messageId: `${ctx.idempotencyKey}:${round}`,
      role: 'ROLE_USER',
      parts: [{ text }],
      ...(resumed && { taskId: carry.taskId, contextId: carry.contextId }),
    }
    ctx.signal.throwIfAborted()
    try {
      const request = SendMessageRequest.fromJSON({ message })
      const reply = await client.sendMessage(request, { signal: ctx.signal })
      if ('messageId' in reply) return messageValue(Message.toJSON(reply))
      return taskOutcome(Task.toJSON(reply), { name, round, maxRounds })
    } catch (error) {
      ctx.signal.throwIfAborted()
      return failed(`the remote agent ${name}: ${messageOf(error)}`)
    }
  }

  const tool: Tool = {
    name,
    description: describe(card),
    inputSchema: INPUT_SCHEMA,
    effect,
    ...(needsApproval !== undefined && { needsApproval }),
    execute,
  }
  return { tool, card }
}
