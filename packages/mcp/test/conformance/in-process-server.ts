// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The in-process server of the ported conformance scenarios (M6 specification, criteria
// preamble): the official server SDK's `createMcpHandler`, reached through a `fetch` that the
// test passes to `connectMcp` and that records each raw request. The global `fetch` is never
// touched. A behaviour the SDK server will not produce comes from a hand-written wire fixture
// (ADR 0010, section 6), named as such where a test passes one.
import type { ModelRequest, ToolResultPart } from '@lugos/core'
import {
  type CallToolResult,
  createMcpHandler,
  type InputRequiredResult,
  McpServer,
  type Tool as McpTool,
} from '@modelcontextprotocol/server'
import type { Check } from './scenarios.ts'

/** The server's endpoint; `.test` never resolves, and nothing but the handler answers it. */
export const MCP_URL = 'http://mcp.test/mcp'

/** The shape of `fetch` that `connectMcp` takes. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

type JsonRecord = Readonly<Record<string, unknown>>

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The JSON-RPC fields of a request body that the checks read. */
export type Rpc = {
  readonly method: string | undefined
  readonly id: unknown
  readonly params: JsonRecord
  readonly meta: JsonRecord | undefined
  readonly name: string | undefined
  readonly arguments: JsonRecord | undefined
}

/** One raw request the client sent, as the server received it. */
export type Recorded = {
  /** A clone of the raw request, its body unread. */
  readonly request: Request
  readonly url: URL
  readonly headers: Headers
  readonly body: unknown
  readonly rpc: Rpc
}

function rpcOf(body: unknown): Rpc {
  const message = isRecord(body) ? body : {}
  const params = isRecord(message.params) ? message.params : {}
  return {
    method: typeof message.method === 'string' ? message.method : undefined,
    id: message.id,
    params,
    meta: isRecord(params._meta) ? params._meta : undefined,
    name: typeof params.name === 'string' ? params.name : undefined,
    arguments: isRecord(params.arguments) ? params.arguments : undefined,
  }
}

/** The request's JSON-RPC id and what a retried `tools/call` carries, as the SDK lifts it. */
export type Retry = {
  readonly id: string | number
  readonly inputResponses: Readonly<Record<string, unknown>> | undefined
  readonly requestState: string | undefined
}

export type ServerSpec = {
  readonly name: string
  /** What `tools/list` answers, verbatim. */
  readonly tools: readonly McpTool[]
  /**
   * What `tools/call` answers for a tool name, its arguments and, on a retry, the client's
   * `inputResponses` and `requestState` (MCP 2026-07-28, multi round-trip requests).
   */
  readonly call: (
    name: string,
    args: JsonRecord | undefined,
    retry: Retry,
  ) => CallToolResult | InputRequiredResult | Promise<CallToolResult | InputRequiredResult>
  /** When set, `tools/list` answers pages of at most this many tools, with a `nextCursor`. */
  readonly pageSize?: number
  /**
   * A hand-written wire fixture (ADR 0010, section 6): an answer to the `index`-th request that
   * the SDK server would not give, or `undefined` to let the SDK server answer.
   */
  readonly wire?: (recorded: Recorded, index: number) => Response | undefined
}

export type ScenarioServer = {
  /** The caller's `fetch`: records the raw request, then answers it in process. */
  readonly fetch: Fetch
  readonly requests: readonly Recorded[]
  /** The recorded requests whose JSON-RPC method is `method`. */
  calls(method: string): readonly Recorded[]
}

/** An MCP server built with the official server SDK, served through an injected `fetch`. */
export function scenarioServer(spec: ServerSpec): ScenarioServer {
  const handler = createMcpHandler(() => {
    const server = new McpServer(
      { name: spec.name, version: '1.0.0' },
      { capabilities: { tools: {} } },
    )
    server.server.setRequestHandler('tools/list', (request) => {
      const { pageSize = spec.tools.length } = spec
      const start = Number(request.params?.cursor ?? 0)
      const end = start + pageSize
      const tools = spec.tools.slice(start, end)
      return end < spec.tools.length ? { tools, nextCursor: String(end) } : { tools }
    })
    server.server.setRequestHandler('tools/call', (request, ctx) =>
      spec.call(request.params.name, request.params.arguments, {
        id: ctx.mcpReq.id,
        inputResponses: ctx.mcpReq.inputResponses,
        requestState: ctx.mcpReq.requestState<string>(),
      }),
    )
    return server
  })
  const requests: Recorded[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    const text = await request.clone().text()
    const body: unknown = text === '' ? undefined : JSON.parse(text)
    const recorded: Recorded = {
      request: request.clone(),
      url: new URL(request.url),
      headers: request.headers,
      body,
      rpc: rpcOf(body),
    }
    requests.push(recorded)
    const answer = spec.wire?.(recorded, requests.length - 1) ?? handler.fetch(request)
    return untilAborted(request.signal, Promise.resolve(answer))
  }
  return {
    fetch,
    requests,
    calls: (method) => requests.filter((recorded) => recorded.rpc.method === method),
  }
}

/** As the platform's `fetch` does, rejects with the signal's reason once the request aborts. */
function untilAborted(signal: AbortSignal, response: Promise<Response>): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason)
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    response.then(resolve, reject)
  })
}

/** A text-only `tools/call` result. */
export const textResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] })

/** The tool results the model received in `request`, in order. */
export function toolResultsIn(request: ModelRequest | undefined): readonly ToolResultPart[] {
  return (request?.messages ?? []).flatMap((message) =>
    message.role === 'tool' ? message.content : [],
  )
}

/**
 * The asserted checks of a scenario that fail: each asserted check in the fixture needs a
 * verdict, `true` when it holds or the reason it fails; a verdict for a check the fixture does
 * not list is an error too, so that the test and the fixture cannot drift apart.
 */
export function failedChecks(
  checks: readonly Check[],
  verdicts: Readonly<Record<string, () => true | string>>,
): string[] {
  const asserted = checks.filter((check) => check.scope === 'asserted')
  const failed = asserted.flatMap((check) => {
    const verdict = verdicts[check.name]
    if (verdict === undefined) return [`${check.id} ${check.name}: no assertion`]
    const outcome = verdict()
    return outcome === true ? [] : [`${check.id} ${check.name}: ${outcome}`]
  })
  const unknown = Object.keys(verdicts)
    .filter((name) => !asserted.some((check) => check.name === name))
    .map((name) => `${name}: not an asserted check of the fixture`)
  return [...failed, ...unknown]
}

// --- SEP-2243 header values, ported from the scenario's checks (dist/index.js 2199) ---

/** The scenario's `Ns`: a string value that must travel Base64-encoded. */
export function needsBase64(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code < 32 || code > 126) return true
  }
  return value !== value.trim()
}

const BASE64 = /^=\?base64\?(.*)\?=$/

function decodeBase64(encoded: string): string {
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function numberProblem(header: string, expected: string): string | undefined {
  const sent = Number(header)
  const wanted = Number(expected)
  if (Number.isNaN(sent) || Number.isNaN(wanted)) {
    return `non-numeric value in number comparison: header='${header}', body='${expected}'`
  }
  const equal = Number.isInteger(wanted) ? sent === wanted : Math.abs(sent - wanted) <= 1e-9
  return equal ? undefined : `numeric header value ${sent} does not match body value ${wanted}`
}

/**
 * The scenario's `checkParamHeader` and `Ps`: why the raw `Mcp-Param-*` header does not carry
 * the body value, or `undefined` when it does. A null or absent value needs no header.
 */
export function paramHeaderProblem(
  raw: string | null,
  value: unknown,
  type: 'string' | 'integer' | 'number' | 'boolean',
): string | undefined {
  if (value === null || value === undefined) return undefined
  if (raw === null) return 'missing header for an x-mcp-header parameter'
  const expected = type === 'boolean' ? (value ? 'true' : 'false') : String(value)
  const numeric = type === 'number' || type === 'integer'
  const match = BASE64.exec(raw)
  if (needsBase64(expected) && match === null) {
    return `value '${expected}' requires Base64 encoding but was sent plain: '${raw}'`
  }
  const decoded = match === null ? raw : decodeBase64(match[1] ?? '')
  if (numeric) return numberProblem(decoded, expected)
  return decoded === expected
    ? undefined
    : `header '${decoded}' (raw '${raw}') is not '${expected}'`
}
