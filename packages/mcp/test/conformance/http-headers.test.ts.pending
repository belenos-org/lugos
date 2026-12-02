// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CF4: the `http-standard-headers`, `http-custom-headers` and `http-invalid-tool-headers`
// client scenarios of the official conformance suite (SEP-2243; ADR 0010, section 8), ported in
// process: each scenario's tools are served verbatim by the official server SDK behind the
// `fetch` passed to `connectMcp`, and every asserted check of the vendored fixture is evaluated
// on the recorded raw requests' headers.
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import {
  failedChecks,
  MCP_URL,
  paramHeaderProblem,
  type Recorded,
  scenarioServer,
  textResult,
  toolResultsIn,
} from './in-process-server.ts'
import { callTurn, runAgent, textTurn } from './runs.ts'
import {
  CUSTOM_HEADER_CALLS,
  CUSTOM_HEADER_TEXT,
  CUSTOM_HEADER_TOOLS,
  INVALID_HEADER_CHECKS,
  INVALID_HEADER_TEXT,
  INVALID_HEADER_TOOLS,
  STANDARD_HEADER_TEXT,
  STANDARD_HEADER_TOOLS,
  scenario,
} from './scenarios.ts'

/** The `x-mcp-header` parameters of `test_custom_headers`: header, argument and value type. */
const MIRRORED: readonly (readonly [string, string, 'string' | 'integer' | 'boolean'])[] = [
  ['Region', 'region', 'string'],
  ['Priority', 'priority', 'integer'],
  ['Verbose', 'verbose', 'boolean'],
  ['Debug', 'debug', 'boolean'],
  ['EmptyVal', 'empty_val', 'string'],
  ['Method', 'method_val', 'string'],
  ['NonAscii', 'non_ascii_val', 'string'],
  ['Whitespace', 'whitespace_val', 'string'],
  ['LeadingSpace', 'leading_space_val', 'string'],
  ['TrailingSpace', 'trailing_space_val', 'string'],
  ['InternalSpace', 'internal_space_val', 'string'],
  ['ControlChar', 'control_char_val', 'string'],
  ['CrLf', 'crlf_val', 'string'],
  ['Tab', 'tab_val', 'string'],
]

/** The single `tools/call` request for `name`, or why there is not exactly one. */
function callOf(requests: readonly Recorded[], name: string): Recorded | string {
  const calls = requests.filter(({ rpc }) => rpc.method === 'tools/call' && rpc.name === name)
  return calls[0] !== undefined && calls.length === 1
    ? calls[0]
    : `${calls.length} calls of ${name}`
}

/** The verdict of `holds` on the call of `name`. */
const onCall =
  (requests: readonly Recorded[], name: string, holds: (call: Recorded) => true | string) =>
  (): true | string => {
    const call = callOf(requests, name)
    return typeof call === 'string' ? call : holds(call)
  }

const headerNames = (call: Recorded) => [...call.headers.keys()]

describe('ported conformance scenarios: SEP-2243 HTTP headers', () => {
  it('FR-CF4: given the http-standard-headers, http-custom-headers and http-invalid-tool-headers scenarios reproduced on the official server SDK, when connectMcp connects and runs call the tools, then every check holds on the recorded raw requests’ headers and the tools with invalid header declarations are not among the listed tools', async () => {
    // http-standard-headers: Mcp-Method on every POST, Mcp-Name on tools/call.
    const standard = scenarioServer({
      name: 'http-standard-headers',
      tools: STANDARD_HEADER_TOOLS,
      call: () => textResult(STANDARD_HEADER_TEXT),
    })
    const standardConnection = await connectMcp({ url: MCP_URL, fetch: standard.fetch })
    const standardRun = await runAgent(standardConnection.tools, [
      callTurn([
        { name: 'test_headers', arguments: {} },
        { name: 'my-hyphenated-tool', arguments: {} },
      ]),
      textTurn('Done.'),
    ])
    await standardConnection.close()

    const methodHeader = (method: string) => () => {
      const sent = standard.calls(method)
      if (sent.length === 0) return `no ${method} request`
      const wrong = sent.find(({ headers }) => headers.get('mcp-method') !== method)
      return wrong === undefined || `Mcp-Method '${String(wrong.headers.get('mcp-method'))}'`
    }
    expect(
      failedChecks(scenario('http-standard-headers').checks, {
        ClientMcpMethodHeader_tools_list: methodHeader('tools/list'),
        ClientMcpMethodHeader_tools_call: methodHeader('tools/call'),
        ClientMcpNameHeader_tools_call: () => {
          const names = standard
            .calls('tools/call')
            .map(({ headers, rpc }) => [headers.get('mcp-name'), rpc.name])
          return (
            (names.length === 2 && names.every(([header, body]) => header === body)) ||
            `Mcp-Name and params.name: ${JSON.stringify(names)}`
          )
        },
      }),
    ).toEqual([])
    // The specification behind the checks: Mcp-Method on all POST requests; and the requests
    // whose checks the harness would skip are indeed never sent.
    for (const { request, headers, rpc } of standard.requests) {
      if (request.method === 'POST') expect(headers.get('mcp-method')).toBe(rpc.method)
    }
    const neverSent = [
      'initialize',
      'notifications/initialized',
      'resources/list',
      'resources/read',
      'prompts/list',
      'prompts/get',
    ]
    for (const method of neverSent) {
      expect(standard.calls(method), method).toEqual([])
    }
    expect(standardRun.result.stopReason).toBe('end')
    expect(
      toolResultsIn(standardRun.model.requests[1]).map(({ kind, output }) => [kind, output]),
    ).toEqual([
      ['value', [{ type: 'text', text: STANDARD_HEADER_TEXT }]],
      ['value', [{ type: 'text', text: STANDARD_HEADER_TEXT }]],
    ])

    // http-custom-headers: x-mcp-header parameters mirrored into Mcp-Param-* headers.
    const custom = scenarioServer({
      name: 'http-custom-headers',
      tools: CUSTOM_HEADER_TOOLS,
      call: () => textResult(CUSTOM_HEADER_TEXT),
    })
    const customConnection = await connectMcp({ url: MCP_URL, fetch: custom.fetch })
    const customRun = await runAgent(customConnection.tools, [
      callTurn(CUSTOM_HEADER_CALLS),
      textTurn('Done.'),
    ])
    await customConnection.close()

    const mirrored = Object.fromEntries(
      MIRRORED.map(([header, key, type]) => [
        `ClientCustomHeader_${header}`,
        onCall(custom.requests, 'test_custom_headers', ({ headers, rpc }) => {
          const problem = paramHeaderProblem(
            headers.get(`mcp-param-${header.toLowerCase()}`),
            rpc.arguments?.[key],
            type,
          )
          return problem ?? true
        }),
      ]),
    )
    const absent = (name: string, header: string) =>
      onCall(custom.requests, name, (call) => {
        const value = call.headers.get(header)
        return value === null || `unexpected ${header}: '${value}'`
      })
    expect(
      failedChecks(scenario('http-custom-headers').checks, {
        ClientSupportsCustomHeaders: onCall(
          custom.requests,
          'test_custom_headers',
          (call) =>
            headerNames(call).some((name) => name.startsWith('mcp-param-')) ||
            'no Mcp-Param-* header',
        ),
        ...mirrored,
        ClientCustomHeaderNoMirrorNumber: absent('test_custom_headers', 'mcp-param-floatval'),
        ClientCustomHeaderNoMirrorUnannotated: absent('test_custom_headers', 'mcp-param-query'),
        ClientCustomHeaderOmitNull: absent('test_custom_headers_null', 'mcp-param-verbose'),
      }),
    ).toEqual([])
    // The arguments reach the server as the model wrote them.
    expect(
      CUSTOM_HEADER_CALLS.map(({ name }) => {
        const call = callOf(custom.requests, name)
        return typeof call === 'string' ? call : call.rpc.arguments
      }),
    ).toEqual(CUSTOM_HEADER_CALLS.map((call) => call.arguments))
    expect(customRun.result.stopReason).toBe('end')

    // http-invalid-tool-headers: tools with invalid declarations are excluded, the valid one kept.
    const invalid = scenarioServer({
      name: 'http-invalid-tool-headers',
      tools: INVALID_HEADER_TOOLS,
      call: () => textResult(INVALID_HEADER_TEXT),
    })
    const invalidConnection = await connectMcp({ url: MCP_URL, fetch: invalid.fetch })
    const invalidNames = Object.keys(INVALID_HEADER_CHECKS)
    const invalidRun = await runAgent(invalidConnection.tools, [
      callTurn([
        { name: 'valid_tool', arguments: { region: 'us-west1' } },
        ...invalidNames.map((name) => ({ name, arguments: {} })),
      ]),
      textTurn('Done.'),
    ])
    await invalidConnection.close()

    const called = new Set(invalid.calls('tools/call').map(({ rpc }) => rpc.name))
    expect(
      failedChecks(scenario('http-invalid-tool-headers').checks, {
        ClientInvalidToolHeadersToolsList: () =>
          invalid.calls('tools/list').length > 0 || 'Client did not send a tools/list request.',
        ClientKeepsValidTool: () => called.has('valid_tool') || "Client did not call 'valid_tool'.",
        ...Object.fromEntries(
          invalidNames.map((name) => [
            `ClientRejectsInvalidTool_${name}`,
            () => !called.has(name) || `Client called '${name}'`,
          ]),
        ),
      }),
    ).toEqual([])
    expect(invalidConnection.tools.map(({ name }) => name)).toEqual(['valid_tool'])
    expect(invalidRun.model.requests[0]?.tools.map(({ name }) => name)).toEqual(['valid_tool'])
    expect(invalidRun.result.stopReason).toBe('end')
  })
})
