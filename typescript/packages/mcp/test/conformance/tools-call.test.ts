// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CF2: the `tools_call` and `request-metadata` client scenarios of the official conformance
// suite (ADR 0010, section 8), ported in process: each scenario's server behaviour comes from
// the official server SDK behind the `fetch` passed to `connectMcp`, and every asserted check of
// the vendored fixture is evaluated on the recorded raw requests and the run's results.
import { isSpecType } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import {
  failedChecks,
  isRecord,
  MCP_URL,
  type Recorded,
  scenarioServer,
  textResult,
  toolResultsIn,
} from './in-process-server.ts'
import { callTurn, runAgent, textTurn } from './runs.ts'
import { ADD_NUMBERS, addNumbersText, SOURCE, scenario } from './scenarios.ts'

const VERSION = SOURCE.specVersion
const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  info: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
} as const

/** The `tools_call` mock's answer: the sum, as text. */
const addNumbers = (name: string, args: Readonly<Record<string, unknown>> | undefined) => {
  if (name !== ADD_NUMBERS.name) throw new Error(`Unknown tool: ${name}`)
  return textResult(addNumbersText(args?.a, args?.b))
}

/** `wire-schema-valid`, ported: the message is a valid client JSON-RPC message per the SDK. */
function schemaProblem(recorded: Recorded): string | undefined {
  const { body } = recorded
  if (!isRecord(body)) return `${recorded.request.method} ${recorded.url.pathname}: no JSON body`
  const payload = { method: body.method, ...('params' in body ? { params: body.params } : {}) }
  const valid =
    'id' in body
      ? isSpecType.JSONRPCRequest(body) && isSpecType.ClientRequest(payload)
      : isSpecType.JSONRPCNotification(body) && isSpecType.ClientNotification(payload)
  return valid ? undefined : `invalid message ${JSON.stringify(body)}`
}

/** True when every recorded request satisfies `holds`, else the first failure, described. */
const everyRequest =
  (requests: readonly Recorded[], holds: (recorded: Recorded) => true | string) =>
  (): true | string => {
    if (requests.length === 0) return 'no request was sent'
    for (const recorded of requests) {
      const outcome = holds(recorded)
      if (outcome !== true) return `${recorded.rpc.method ?? '(no method)'}: ${outcome}`
    }
    return true
  }

/** `request-metadata`'s capability check: absent, or declared as a non-array object. */
const capability = (requests: readonly Recorded[], key: string) =>
  everyRequest(requests, ({ rpc }) => {
    const capabilities = rpc.meta?.[META.capabilities]
    if (!isRecord(capabilities) || !(key in capabilities)) return true
    return (
      isRecord(capabilities[key]) || `${key} capability is ${JSON.stringify(capabilities[key])}`
    )
  })

/** The `request-metadata` scenario's first answer, whatever the request: -32022. */
function rejectFirst(recorded: Recorded, index: number): Response | undefined {
  if (index > 0) return undefined
  // Hand-written wire fixture (ADR 0010, section 6): the SDK server never rejects a version it
  // supports, while the scenario rejects every client's first request this way.
  const requested =
    recorded.headers.get('mcp-protocol-version') ?? String(recorded.rpc.meta?.[META.version] ?? '')
  return Response.json(
    {
      jsonrpc: '2.0',
      id: recorded.rpc.id ?? null,
      error: {
        code: -32022,
        message: 'Unsupported protocol version',
        data: { supported: [VERSION], requested },
      },
    },
    { status: 400 },
  )
}

describe('ported conformance scenarios: tools_call and request-metadata', () => {
  it('FR-CF2: given the tools_call and request-metadata scenarios reproduced on the official server SDK, when connectMcp connects and a run calls a tool, then every check of both scenarios in the fixture holds on the recorded requests and results', async () => {
    // tools_call: the stateless mock lists add_numbers and answers its sum.
    const tools = scenarioServer({ name: 'tools_call', tools: [ADD_NUMBERS], call: addNumbers })
    const toolsConnection = await connectMcp({ url: MCP_URL, fetch: tools.fetch })
    const toolsRun = await runAgent(toolsConnection.tools, [
      callTurn([{ name: 'add_numbers', arguments: { a: 2, b: 3 } }]),
      textTurn('5'),
    ])
    await toolsConnection.close()

    const added = tools.calls('tools/call').find(({ rpc }) => rpc.name === 'add_numbers')
    expect(
      failedChecks(scenario('tools_call').checks, {
        ToolAddNumbers: () =>
          added === undefined
            ? 'Tool was not called by client'
            : (typeof added.rpc.arguments?.a === 'number' &&
                typeof added.rpc.arguments.b === 'number') ||
              `arguments ${JSON.stringify(added.rpc.arguments)}`,
        WireSchemaValid: everyRequest(
          tools.requests,
          (recorded) => schemaProblem(recorded) ?? true,
        ),
      }),
    ).toEqual([])
    expect(toolsRun.result.stopReason).toBe('end')
    expect(toolResultsIn(toolsRun.model.requests[1])).toEqual([
      {
        type: 'tool-result',
        callId: 'call-1',
        name: 'add_numbers',
        kind: 'value',
        output: [{ type: 'text', text: addNumbersText(2, 3) }],
      },
    ])

    // request-metadata: the first request is rejected with -32022; the client must retry with
    // the supported version. The SDK server then lists the tools_call tool, so that a tools/call
    // is checked too (the scenario's own server lists none).
    const metadata = scenarioServer({
      name: 'request-metadata',
      tools: [ADD_NUMBERS],
      call: addNumbers,
      wire: rejectFirst,
    })
    const metadataConnection = await connectMcp({ url: MCP_URL, fetch: metadata.fetch })
    const metadataRun = await runAgent(metadataConnection.tools, [
      callTurn([{ name: 'add_numbers', arguments: { a: 1, b: 2 } }]),
      textTurn('3'),
    ])
    await metadataConnection.close()

    const posts = metadata.requests.filter(({ request }) => request.method === 'POST')
    const retries = posts.slice(1)
    expect(
      failedChecks(scenario('request-metadata').checks, {
        ClientSendsVersionHeader: everyRequest(
          posts,
          ({ headers }) => headers.has('mcp-protocol-version') || 'no MCP-Protocol-Version header',
        ),
        ClientPopulatesMeta: everyRequest(
          posts,
          ({ rpc }) =>
            (Boolean(rpc.meta?.[META.version]) && Boolean(rpc.meta?.[META.capabilities])) ||
            `_meta ${JSON.stringify(rpc.meta)}`,
        ),
        ClientSendsClientInfo: everyRequest(
          posts,
          ({ rpc }) => Boolean(rpc.meta?.[META.info]) || `_meta ${JSON.stringify(rpc.meta)}`,
        ),
        ClientVersionHeaderMatchesMeta: everyRequest(posts, ({ headers, rpc }) => {
          const header = headers.get('mcp-protocol-version')
          const meta = rpc.meta?.[META.version]
          if (header === null || meta === undefined) return 'header or _meta version missing'
          return header === meta || `header ${header}, _meta ${String(meta)}`
        }),
        ClientDeclaresRootsCapability: capability(posts, 'roots'),
        ClientDeclaresSamplingCapability: capability(posts, 'sampling'),
        ClientDeclaresElicitationCapability: capability(posts, 'elicitation'),
        ClientRetrySupportedVersion: everyRequest(
          retries,
          ({ headers, rpc }) =>
            (headers.get('mcp-protocol-version') === VERSION &&
              rpc.meta?.[META.version] === VERSION) ||
            `retried with header ${String(headers.get('mcp-protocol-version'))} and _meta ${String(rpc.meta?.[META.version])}`,
        ),
      }),
    ).toEqual([])
    expect(retries.map(({ rpc }) => rpc.method)).toContain('tools/call')
    expect(metadataRun.result.stopReason).toBe('end')
    expect(toolResultsIn(metadataRun.model.requests[1])).toEqual([
      {
        type: 'tool-result',
        callId: 'call-1',
        name: 'add_numbers',
        kind: 'value',
        output: [{ type: 'text', text: addNumbersText(1, 2) }],
      },
    ])
  })
})
