// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The connection (ADR 0010, sections 1 and 2): the official client SDK, pinned to MCP
// 2026-07-28, over the caller's `fetch`; every tool listed once and returned as a core `Tool`.
import {
  type Effect,
  type IdGen,
  LugosConfigError,
  LugosError,
  randomIds,
  type Tool,
  type ToolContext,
  toolError,
} from '@lugos/core'
import type { Tool as McpTool } from '@modelcontextprotocol/client'
import { nextOf, startOf } from '../domain/rounds.ts'
import {
  checkNames,
  effectOf,
  failed,
  isObject,
  type McpToolInfo,
  outputOf,
  schemaOf,
} from '../domain/tools.ts'
import { distinctIds } from './distinct-ids.ts'

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type McpOptions = {
  /** The server's endpoint: there is no default server. */
  readonly url: string | URL
  /** The caller's `fetch`: the only way out to the network. */
  readonly fetch: Fetch
  /** Headers added to every request, read at each request (credentials). */
  readonly headers?: () => Readonly<Record<string, string>>
  /** Prepended to every tool name: one per server keeps names apart. */
  readonly prefix?: string
  /** Keeps a listed tool; a dropped tool is not checked. Default: every listed tool. */
  readonly include?: (tool: McpToolInfo) => boolean
  /** Whether the server's annotations may relax a safeguard. Default `false`. */
  readonly trust?: boolean | ((tool: McpToolInfo) => boolean)
  /** A tool's effect by its MCP name, whatever the trust; a key no listed tool has is refused. */
  readonly effects?: Readonly<Record<string, Effect>>
  /** A tool's `needsApproval`, from what the server declares about it. */
  readonly needsApproval?: (tool: McpToolInfo) => Tool['needsApproval']
  /** How many times one tool call may ask for input. Default 10. */
  readonly maxRounds?: number
  /** The source of each connection's request id prefix. Default: random UUIDs. */
  readonly ids?: IdGen
  /**
   * Keys set in `params._meta` of each `tools/call`, every round included, read with the tool
   * call's context at each request: for example a run's trace context. A key the protocol
   * reserves (`progressToken`, `io.modelcontextprotocol/…`) fails the tool call. Default: none.
   */
  readonly meta?: (ctx: ToolContext) => Readonly<Record<string, string>>
}

export type McpConnection = {
  /** The server's tools, listed once, at connection. */
  readonly tools: readonly Tool[]
  close(): Promise<void>
}

/** The only protocol version spoken, without fallback (ADR 0010, section 1). */
const VERSION = '2026-07-28'

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Connects to an MCP 2026-07-28 server and lists its tools once. Rejects with `LugosError` code
 * `mcp_unavailable` when the server cannot be reached or does not speak 2026-07-28, and with
 * `LugosConfigError` for invalid options or tool names.
 */
export async function connectMcp(options: McpOptions): Promise<McpConnection> {
  const { url, maxRounds = 10, ids = randomIds } = options
  if (!Number.isInteger(maxRounds) || maxRounds < 1) {
    throw new LugosConfigError(`maxRounds must be a positive integer, not ${maxRounds}`)
  }
  if (!URL.canParse(url)) throw new LugosConfigError(`the MCP server URL ${String(url)} is invalid`)
  // Loaded here rather than imported at the top: the SDK's zod adds globalThis keys as it
  // loads, and importing @lugos/mcp has no side effect.
  const { Client, isInputRequiredResult, StreamableHTTPClientTransport } = await import(
    '@modelcontextprotocol/client'
  )
  const client = new Client(
    { name: 'lugos', version: '0' },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: VERSION } },
      inputRequired: { autoFulfill: false },
    },
  )
  const http = new StreamableHTTPClientTransport(new URL(url), { fetch: withHeaders(options) })
  // Each connection tags its request ids, so a retry after a restart never repeats an id.
  const transport = distinctIds(http, `lugos-${ids.next()}:`)
  let listed: McpTool[]
  try {
    await client.connect(transport)
    listed = (await client.listTools()).tools
  } catch (error) {
    await client.close()
    throw new LugosError('mcp_unavailable', `MCP server ${String(url)}: ${messageOf(error)}`)
  }
  const call: Call = async (tool, input, ctx) => {
    const { signal, answer, carry } = ctx
    if (!isObject(input)) return toolError('input_invalid', 'the arguments must be an object')
    const { outputSchema: _, ...toolDefinition } = tool
    // The rounds of ADR 0010, section 4: every answer goes back with the same arguments.
    let step = startOf(carry, answer)
    try {
      while (step.kind === 'send') {
        const { round, ...retry } = step.send
        const meta = metaOf(options, ctx)
        const params = { name: tool.name, arguments: input, ...retry, ...(meta && { _meta: meta }) }
        const result = await client.callTool(params, {
          allowInputRequired: true,
          toolDefinition,
          signal,
        })
        if (!isInputRequiredResult(result)) return outputOf(result)
        step = nextOf(result, round, maxRounds)
      }
      return step.value
    } catch (error) {
      return failed(messageOf(error))
    }
  }
  try {
    return { tools: toolsOf(listed, options, call), close: () => client.close() }
  } catch (error) {
    await client.close()
    throw error
  }
}

type Call = (tool: McpTool, input: unknown, ctx: ToolContext) => Promise<unknown>

/**
 * Keys the protocol reserves: `progressToken`, and every key whose prefix (the dotted labels
 * before a `/`) has `modelcontextprotocol` or `mcp` as its second label.
 */
const RESERVED = /^progressToken$|^[^./]+\.(?:modelcontextprotocol|mcp)(?:\.[^/]*)?\//

/** The caller's `meta` keys for one request, refused when the protocol reserves one. */
function metaOf({ meta }: McpOptions, ctx: ToolContext) {
  const keys = meta?.(ctx) ?? {}
  for (const key of Object.keys(keys)) {
    if (RESERVED.test(key)) {
      throw new LugosConfigError(`meta returns ${key}, a key the MCP protocol reserves`)
    }
  }
  return Object.keys(keys).length > 0 ? { ...keys } : undefined
}

/**
 * The caller's `fetch`, with its `headers` read and set on each request, and no redirect followed:
 * the SDK would send a same-origin 307 or 308 again with those headers, so a 3xx answer (or a
 * browser's opaque redirect) rejects, a failure like any other (ADR 0024, fact 10).
 */
function withHeaders({ fetch, headers }: McpOptions): Fetch {
  return async (input, init) => {
    const request = new Request(new Request(input, init), { redirect: 'manual' })
    for (const [name, value] of Object.entries(headers?.() ?? {})) request.headers.set(name, value)
    const response = await fetch(request)
    const { status, type } = response
    if (type !== 'opaqueredirect' && (status < 300 || status > 399)) return response
    await response.body?.cancel()
    throw new Error(`the MCP server answered HTTP ${status}, a redirect lugos does not follow`)
  }
}

const infoOf = ({ name, title, description, annotations }: McpTool): McpToolInfo => ({
  name,
  ...(title !== undefined && { title }),
  ...(description !== undefined && { description }),
  annotations: { ...annotations },
})

/** Selects, checks and wraps the listed tools (ADR 0010, sections 2 and 3). */
function toolsOf(listed: readonly McpTool[], options: McpOptions, call: Call): Tool[] {
  const { prefix = '', include = () => true, trust = false, needsApproval } = options
  const effects = new Map(Object.entries(options.effects ?? {}))
  const tools = listed.map((tool) => ({ tool, info: infoOf(tool) }))
  for (const name of effects.keys()) {
    if (!tools.some(({ info }) => info.name === name)) {
      throw new LugosConfigError(`effects names "${name}", which the MCP server does not list`)
    }
  }
  const kept = tools.filter(({ info }) => include(info))
  checkNames(kept.map(({ info }) => prefix + info.name))
  return kept.map(({ tool, info }): Tool => {
    const trusted = typeof trust === 'function' ? trust(info) : trust
    const approval = needsApproval?.(info)
    return {
      name: prefix + info.name,
      description: info.description ?? '',
      inputSchema: schemaOf(tool),
      ...effectOf(info, trusted, effects.get(info.name)),
      ...(approval !== undefined && { needsApproval: approval }),
      execute: (input, ctx) => call(tool, input, ctx),
    }
  })
}
