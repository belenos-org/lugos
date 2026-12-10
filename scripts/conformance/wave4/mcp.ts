// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The MCP fixtures (ADR 0024, section 7; FR-PRO4, FR-PRO13, FR-PRO14): the seven applicable
// scenarios of the official conformance suite, replayed as the reference's tests replay them
// (`packages/mcp/test/conformance/*.test.ts`) on the official server SDK in process, through the
// test-support modules `in-process-server.ts`, `scenarios.ts`, `runs.ts` and `rounds.ts`, and a
// tool call aborted in flight (`packages/mcp/test/usage/abort-a-tool-call.test.ts`).
// `connectMcp` takes `ids: sequentialIds('conn-')`, so each connection's request ids carry the tag
// `lugos-conn-<n>:`. Each file `mcp/scenarios/<name>.json` holds, in order, every exchange of the
// scenario: the request (method, URL, every header by lower-case name, the body as canonical JSON)
// and the server's answer (status, content type, body text); the tools the connections listed;
// the scripted model turns; the tool results each run's model received; and the names of the
// scenario's asserted checks. `mcpProblems` evaluates every asserted check of the vendored fixture
// on the exchanges on disk, as the reference's tests evaluate it on the recorded requests.
// A behaviour the SDK server will not produce comes, as in those tests, from a hand-written wire
// answer, copied here from the test that defines it and named `wire` in the fixture.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type Agent,
  defineAgent,
  type JsonValue,
  type ModelStreamPart,
  type RunResult,
  type Tool,
} from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { type FakeModel, fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { createMcpHandler, isSpecType, McpServer } from '@modelcontextprotocol/server'
import {
  type Fetch,
  failedChecks,
  MCP_URL,
  paramHeaderProblem,
  type Recorded,
  scenarioServer,
  textResult,
  toolResultsIn,
} from '../../../typescript/packages/mcp/test/conformance/in-process-server.ts'
import {
  inputRequired,
  resumeApproved,
  roundsAgent,
} from '../../../typescript/packages/mcp/test/conformance/rounds.ts'
import { callTurn, textTurn } from '../../../typescript/packages/mcp/test/conformance/runs.ts'
import {
  ADD_NUMBERS,
  addNumbersText,
  CANARY_DOCUMENT,
  CANARY_PATH,
  CUSTOM_HEADER_CALLS,
  CUSTOM_HEADER_TEXT,
  CUSTOM_HEADER_TOOLS,
  INVALID_HEADER_CHECKS,
  INVALID_HEADER_TEXT,
  INVALID_HEADER_TOOLS,
  MRTR_FORM,
  MRTR_TEXT,
  MRTR_TOOLS,
  refTool,
  STANDARD_HEADER_TEXT,
  STANDARD_HEADER_TOOLS,
  SOURCE as SUITE,
  scenario,
} from '../../../typescript/packages/mcp/test/conformance/scenarios.ts'
import { type Exchange, recording } from './exchanges.ts'

const FIXTURES = 'conformance/fixtures/mcp'
export const MCP_SCENARIOS = `${FIXTURES}/scenarios`
export const MCP_ABORT = `${FIXTURES}/abort.json`
const CONFORMANCE = 'packages/mcp/test/conformance'
/** The id source of every connection: its requests' ids carry `lugos-conn-<n>:`. */
export const CONNECTION_IDS = 'conn-'

const connection = (fetch: Fetch) =>
  connectMcp({ url: MCP_URL, fetch, ids: sequentialIds(CONNECTION_IDS) })

/** What the model sees of a listed tool. */
const listedOf = (tools: readonly Tool[]) =>
  tools.map(({ name, description, inputSchema, effect }) => ({
    name,
    description,
    inputSchema,
    effect: effect ?? null,
  }))

/** Runs an agent over `tools` whose model follows `script`, as `runs.ts` does, deterministically. */
async function runAgent(tools: readonly Tool[], script: readonly (readonly ModelStreamPart[])[]) {
  const model: FakeModel = fakeModel(script)
  const agent = defineAgent({
    name: 'assistant',
    model,
    tools,
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds('cf-'),
  })
  const result = await agent.run('Use the tools.').result
  return { model, result }
}

type RunSummary = {
  readonly stopReason: RunResult['stopReason']
  readonly toolResults: JsonValue
}

const summary = (model: FakeModel, result: RunResult): RunSummary => ({
  stopReason: result.stopReason,
  toolResults: JSON.parse(JSON.stringify(toolResultsIn(model.requests[1]))),
})

type ScenarioRecord = {
  readonly name: string
  readonly title: string
  readonly exchanges: readonly Exchange[]
  readonly listed: JsonValue
  readonly script: JsonValue
  readonly runs: readonly RunSummary[]
}

// --- The scenarios, as the reference's tests drive them ---

const addNumbers = (name: string, args: Readonly<Record<string, unknown>> | undefined) => {
  if (name !== ADD_NUMBERS.name) throw new Error(`Unknown tool: ${name}`)
  return textResult(addNumbersText(args?.a, args?.b))
}

const META_VERSION = 'io.modelcontextprotocol/protocolVersion'

/** `tools-call.test.ts`: the request-metadata scenario rejects every client's first request. */
function rejectFirst(recorded: Recorded, index: number): Response | undefined {
  if (index > 0) return undefined
  const requested =
    recorded.headers.get('mcp-protocol-version') ?? String(recorded.rpc.meta?.[META_VERSION] ?? '')
  return Response.json(
    {
      jsonrpc: '2.0',
      id: recorded.rpc.id ?? null,
      error: {
        code: -32022,
        message: 'Unsupported protocol version',
        data: { supported: [SUITE.specVersion], requested },
      },
    },
    { status: 400 },
  )
}

async function oneRun(
  name: string,
  title: string,
  spec: Parameters<typeof scenarioServer>[0],
  script: readonly (readonly ModelStreamPart[])[],
  wire?: (request: Request) => string | undefined,
): Promise<ScenarioRecord> {
  const server = scenarioServer(spec)
  const { fetch, exchanges } = recording(server.fetch, wire)
  const connected = await connection(fetch)
  const { model, result } = await runAgent(connected.tools, script)
  await connected.close()
  return {
    name,
    title,
    exchanges,
    listed: listedOf(connected.tools),
    script: JSON.parse(JSON.stringify(script)),
    runs: [summary(model, result)],
  }
}

const FR_CF2 =
  'FR-CF2: given the tools_call and request-metadata scenarios reproduced on the official server SDK, when connectMcp connects and a run calls a tool, then every check of both scenarios in the fixture holds on the recorded requests and results'
const FR_CF4 =
  'FR-CF4: given the http-standard-headers, http-custom-headers and http-invalid-tool-headers scenarios reproduced on the official server SDK, when connectMcp connects and runs call the tools, then every check holds on the recorded raw requests’ headers and the tools with invalid header declarations are not among the listed tools'
const FR_CF5 =
  'FR-CF5: given the json-schema-ref-no-deref scenario, a tool whose inputSchema holds a $ref to a URL, when connectMcp lists it and a run’s model receives and calls it, then the model’s tool definition holds the $ref unchanged and no request is made to its URL, as the recorded requests and denyNetwork show'
const FR_CF3 =
  'FR-CF3: given the sep-2322-client-request-state scenario, reproduced on the server, when runs are resumed approved, two of them in parallel, then every check of the scenario holds: the exact requestState echo, a new id, no requestState when absent, the parallel retries isolated, an answer without resultType never retried; that answer ends the call tool_failed'

const firstRequestWire = () => {
  let index = 0
  return () => (index++ === 0 ? 'the -32022 answer of tools-call.test.ts (rejectFirst)' : undefined)
}

const CANARY_URL = new URL(CANARY_PATH, MCP_URL).href

const ask = (message: string) => ({
  method: 'elicitation/create' as const,
  params: { message, requestedSchema: MRTR_FORM },
})

/** `request-state.test.ts`: the scenario's mock, with its answer without `resultType`. */
async function requestState(): Promise<ScenarioRecord> {
  const noResultType = ({ rpc }: Recorded): Response | undefined => {
    if (rpc.method !== 'tools/call' || rpc.name !== 'test_mrtr_no_result_type') return undefined
    const retried = rpc.params.inputResponses !== undefined
    const text = retried ? 'unexpected-retry' : MRTR_TEXT.noResultType
    const result = { content: [{ type: 'text', text }] }
    return Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: retried ? { resultType: 'complete', ...result } : result,
    })
  }
  const server = scenarioServer({
    name: 'mrtr-mock-server',
    tools: MRTR_TOOLS,
    wire: noResultType,
    call: (name, _args, { id, inputResponses }) => {
      if (name === 'test_mrtr_echo_state') {
        if (inputResponses !== undefined) return textResult(MRTR_TEXT.echo)
        const sent = JSON.stringify({ nonce: 'nonce-1', originalId: id })
        return inputRequired({ confirm: ask(MRTR_TEXT.echoMessage) }, sent)
      }
      if (name === 'test_mrtr_no_state') {
        if (inputResponses !== undefined) return textResult(MRTR_TEXT.noState)
        return inputRequired({ confirm: ask(MRTR_TEXT.noStateMessage) })
      }
      return textResult(MRTR_TEXT.unrelated)
    },
  })
  const { fetch, exchanges } = recording(server.fetch)
  const connected = await connection(fetch)
  const calling = (...names: string[]) => [
    callTurn(names.map((name) => ({ name, arguments: {} }))),
    textTurn('Done.'),
  ]
  const script = {
    echo: calling('test_mrtr_echo_state'),
    noState: calling('test_mrtr_no_state'),
    other: calling('test_mrtr_unrelated', 'test_mrtr_no_result_type'),
  }
  const echo = roundsAgent(connected.tools, script.echo)
  const noState = roundsAgent(connected.tools, script.noState)
  const other = roundsAgent(connected.tools, script.other)
  const echoAsked = await echo.agent.run('Echo the state.').result
  const noStateAsked = await noState.agent.run('Use no state.').result
  const content = { confirmed: true }
  const resumed = (agent: Agent, asked: RunResult) => {
    if (asked.state === undefined) throw new Error('sep-2322: the run did not interrupt')
    return resumeApproved(agent, asked.state, content)
  }
  const finished = await Promise.all([
    resumed(echo.agent, echoAsked),
    resumed(noState.agent, noStateAsked),
    other.agent.run('Call the other tools.').result,
  ])
  await connected.close()
  return {
    name: 'sep-2322-client-request-state',
    title: FR_CF3,
    exchanges: exchanges.map((exchange) =>
      exchange.request.body?.includes('"test_mrtr_no_result_type"')
        ? { ...exchange, wire: 'the answer without resultType of request-state.test.ts' }
        : exchange,
    ),
    listed: listedOf(connected.tools),
    script: JSON.parse(JSON.stringify(script)),
    runs: [
      { stopReason: echoAsked.stopReason, toolResults: [] },
      { stopReason: noStateAsked.stopReason, toolResults: [] },
      summary(echo.model, finished[0]),
      summary(noState.model, finished[1]),
      summary(other.model, finished[2]),
    ],
  }
}

/** The seven scenarios, in the order of the requirements file. */
async function scenarioRecords(): Promise<ScenarioRecord[]> {
  const records: ScenarioRecord[] = []
  records.push(
    await oneRun(
      'tools_call',
      FR_CF2,
      { name: 'tools_call', tools: [ADD_NUMBERS], call: addNumbers },
      [callTurn([{ name: 'add_numbers', arguments: { a: 2, b: 3 } }]), textTurn('5')],
    ),
  )
  records.push(
    await oneRun(
      'request-metadata',
      FR_CF2,
      { name: 'request-metadata', tools: [ADD_NUMBERS], call: addNumbers, wire: rejectFirst },
      [callTurn([{ name: 'add_numbers', arguments: { a: 1, b: 2 } }]), textTurn('3')],
      firstRequestWire(),
    ),
  )
  records.push(await requestState())
  records.push(
    await oneRun(
      'http-standard-headers',
      FR_CF4,
      {
        name: 'http-standard-headers',
        tools: STANDARD_HEADER_TOOLS,
        call: () => textResult(STANDARD_HEADER_TEXT),
      },
      [
        callTurn([
          { name: 'test_headers', arguments: {} },
          { name: 'my-hyphenated-tool', arguments: {} },
        ]),
        textTurn('Done.'),
      ],
    ),
  )
  records.push(
    await oneRun(
      'http-custom-headers',
      FR_CF4,
      {
        name: 'http-custom-headers',
        tools: CUSTOM_HEADER_TOOLS,
        call: () => textResult(CUSTOM_HEADER_TEXT),
      },
      [callTurn(CUSTOM_HEADER_CALLS), textTurn('Done.')],
    ),
  )
  // The client SDK warns on the console for each tool it excludes; the generator's output stays
  // its own, so those warnings are dropped while this scenario runs.
  const warn = console.warn
  console.warn = () => {}
  records.push(
    await oneRun(
      'http-invalid-tool-headers',
      FR_CF4,
      {
        name: 'http-invalid-tool-headers',
        tools: INVALID_HEADER_TOOLS,
        call: () => textResult(INVALID_HEADER_TEXT),
      },
      [
        callTurn([
          { name: 'valid_tool', arguments: { region: 'us-west1' } },
          ...Object.keys(INVALID_HEADER_CHECKS).map((name) => ({ name, arguments: {} })),
        ]),
        textTurn('Done.'),
      ],
    ).finally(() => {
      console.warn = warn
    }),
  )
  const canary = ({ url }: Recorded): Response | undefined =>
    url.pathname === CANARY_PATH ? Response.json(CANARY_DOCUMENT) : undefined
  records.push(
    await oneRun(
      'json-schema-ref-no-deref',
      FR_CF5,
      {
        name: 'json-schema-ref-no-deref',
        tools: [refTool(CANARY_URL)],
        call: () => textResult('user u-1'),
        wire: canary,
      },
      [callTurn([{ name: 'lookup_user', arguments: { id: 'u-1' } }]), textTurn('Found.')],
    ),
  )
  return records
}

/**
 * `abort-a-tool-call.test.ts`: a tool call in flight when the run's signal aborts. Every request
 * is recorded, the aborted `tools/call` with a null response, and whatever the reference sends
 * after the abort, until the connection closes.
 */
async function abortRecord() {
  let started = () => {}
  const inFlight = new Promise<void>((resolve) => {
    started = resolve
  })
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'slow', version: '1.0.0' })
    server.registerTool('slow', { description: 'Never answers.' }, () => {
      started()
      return new Promise(() => {})
    })
    return server
  })
  const inner: Fetch = (input, init) => {
    const request = new Request(input, init)
    return new Promise((resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason))
      handler.fetch(request).then(resolve, reject)
    })
  }
  const { fetch, exchanges } = recording(inner)
  const connected = await connectMcp({
    url: 'http://slow.test/mcp',
    fetch,
    ids: sequentialIds(CONNECTION_IDS),
  })
  const script: ModelStreamPart[][] = [
    [
      { type: 'tool-call', callId: 'c1', name: 'slow', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
  ]
  const agent = defineAgent({
    name: 'waiter',
    model: fakeModel(script),
    tools: connected.tools,
    budget: { maxSteps: 2 },
    clock: fixedClock(0),
    ids: sequentialIds('ab-'),
  })
  const controller = new AbortController()
  const result = agent.run('Wait.', { signal: controller.signal }).result
  await inFlight
  const before = exchanges.length
  controller.abort()
  const { stopReason } = await result
  await connected.close()
  return {
    source: 'packages/mcp/test/usage/abort-a-tool-call.test.ts',
    title:
      'FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is aborted, then the tools/call request’s signal is aborted and the run ends aborted',
    url: 'http://slow.test/mcp',
    ids: CONNECTION_IDS,
    listed: listedOf(connected.tools),
    script,
    stopReason,
    /** The index of the first exchange sent after the abort. */
    afterAbort: before,
    exchanges,
  }
}

/** The MCP fixture files, by path. Fails when a scenario's own checks do not hold. */
export async function mcpFixtures(pin: string): Promise<Map<string, unknown>> {
  const files = new Map<string, unknown>()
  for (const record of await scenarioRecords()) {
    const path = `${MCP_SCENARIOS}/${record.name}.json`
    const checks = scenario(record.name).checks.filter((check) => check.scope === 'asserted')
    const fixture = {
      pin,
      version: 1,
      source: `${CONFORMANCE}/${sourceOf(record.name)}`,
      title: record.title,
      suite: { package: SUITE.package, version: SUITE.version, specVersion: SUITE.specVersion },
      scenario: record.name,
      url: MCP_URL,
      ids: CONNECTION_IDS,
      checks: checks.map(({ id, name }) => ({ id, name })),
      listed: record.listed,
      script: record.script,
      runs: record.runs,
      exchanges: record.exchanges,
    }
    const problems = scenarioProblems(fixture)
    if (problems.length > 0) throw new Error(`${path}: ${problems.join('; ')}`)
    files.set(path, fixture)
  }
  files.set(MCP_ABORT, { pin, version: 1, ...(await abortRecord()) })
  return files
}

const sourceOf = (name: string) =>
  ({
    tools_call: 'tools-call.test.ts',
    'request-metadata': 'tools-call.test.ts',
    'sep-2322-client-request-state': 'request-state.test.ts',
    'http-standard-headers': 'http-headers.test.ts',
    'http-custom-headers': 'http-headers.test.ts',
    'http-invalid-tool-headers': 'http-headers.test.ts',
    'json-schema-ref-no-deref': 'json-schema-ref.test.ts',
  })[name] ?? name

// --- The scenarios' checks, on the exchanges as a file holds them ---

type JsonRecord = Readonly<Record<string, unknown>>
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** One request read back from a file, in the shape the reference's checks read. */
type Sent = {
  readonly method: string
  readonly url: URL
  readonly headers: Headers
  readonly body: unknown
  readonly rpc: Recorded['rpc']
  readonly answer: unknown
}

function sentOf(exchange: Exchange): Sent {
  const body: unknown =
    exchange.request.body === null ? undefined : JSON.parse(exchange.request.body)
  const message = isRecord(body) ? body : {}
  const params = isRecord(message.params) ? message.params : {}
  return {
    method: exchange.request.method,
    url: new URL(exchange.request.url),
    headers: new Headers(exchange.request.headers.map(([name, value]) => [name, value])),
    body,
    rpc: {
      method: typeof message.method === 'string' ? message.method : undefined,
      id: message.id,
      params,
      meta: isRecord(params._meta) ? params._meta : undefined,
      name: typeof params.name === 'string' ? params.name : undefined,
      arguments: isRecord(params.arguments) ? params.arguments : undefined,
    },
    answer: answerOf(exchange.response?.body ?? ''),
  }
}

/** The JSON-RPC answer in a response body, JSON or one SSE `data:` event. */
function answerOf(body: string): unknown {
  const text = body.trimStart().startsWith('{')
    ? body
    : body
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n')
  try {
    return text === '' ? undefined : JSON.parse(text)
  } catch {
    return undefined
  }
}

const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  info: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
} as const

const everyRequest =
  (requests: readonly Sent[], holds: (sent: Sent) => true | string) => (): true | string => {
    if (requests.length === 0) return 'no request was sent'
    for (const sent of requests) {
      const outcome = holds(sent)
      if (outcome !== true) return `${sent.rpc.method ?? '(no method)'}: ${outcome}`
    }
    return true
  }

function schemaProblem(sent: Sent): string | undefined {
  const { body } = sent
  if (!isRecord(body)) return `${sent.method} ${sent.url.pathname}: no JSON body`
  const payload = { method: body.method, ...('params' in body ? { params: body.params } : {}) }
  const valid =
    'id' in body
      ? isSpecType.JSONRPCRequest(body) && isSpecType.ClientRequest(payload)
      : isSpecType.JSONRPCNotification(body) && isSpecType.ClientNotification(payload)
  return valid ? undefined : `invalid message ${JSON.stringify(body)}`
}

const capability = (requests: readonly Sent[], key: string) =>
  everyRequest(requests, ({ rpc }) => {
    const capabilities = rpc.meta?.[META.capabilities]
    if (!isRecord(capabilities) || !(key in capabilities)) return true
    return (
      isRecord(capabilities[key]) || `${key} capability is ${JSON.stringify(capabilities[key])}`
    )
  })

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

function onCall(requests: readonly Sent[], name: string, holds: (call: Sent) => true | string) {
  return (): true | string => {
    const calls = requests.filter(({ rpc }) => rpc.method === 'tools/call' && rpc.name === name)
    const [call] = calls
    return call !== undefined && calls.length === 1
      ? holds(call)
      : `${calls.length} calls of ${name}`
  }
}

/** The verdicts of each scenario's asserted checks, ported from its reference test. */
function verdictsOf(name: string, sent: readonly Sent[]): Record<string, () => true | string> {
  const calls = (method: string) => sent.filter(({ rpc }) => rpc.method === method)
  const posts = sent.filter(({ method }) => method === 'POST')
  switch (name) {
    case 'tools_call': {
      const added = calls('tools/call').find(({ rpc }) => rpc.name === 'add_numbers')
      return {
        ToolAddNumbers: () =>
          added === undefined
            ? 'Tool was not called by client'
            : (typeof added.rpc.arguments?.a === 'number' &&
                typeof added.rpc.arguments.b === 'number') ||
              `arguments ${JSON.stringify(added.rpc.arguments)}`,
        WireSchemaValid: everyRequest(sent, (each) => schemaProblem(each) ?? true),
      }
    }
    case 'request-metadata': {
      const retries = posts.slice(1)
      return {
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
        ClientRetrySupportedVersion: () =>
          !retries.some(({ rpc }) => rpc.method === 'tools/call')
            ? 'no tools/call after the rejected request'
            : everyRequest(
                retries,
                ({ headers, rpc }) =>
                  (headers.get('mcp-protocol-version') === SUITE.specVersion &&
                    rpc.meta?.[META.version] === SUITE.specVersion) ||
                  `retried with header ${String(headers.get('mcp-protocol-version'))} and _meta ${String(rpc.meta?.[META.version])}`,
              )(),
      }
    }
    case 'sep-2322-client-request-state':
      return requestStateVerdicts(sent)
    case 'http-standard-headers': {
      const methodHeader = (method: string) => () => {
        const list = calls(method)
        if (list.length === 0) return `no ${method} request`
        const wrong = list.find(({ headers }) => headers.get('mcp-method') !== method)
        return wrong === undefined || `Mcp-Method '${String(wrong.headers.get('mcp-method'))}'`
      }
      return {
        ClientMcpMethodHeader_tools_list: methodHeader('tools/list'),
        ClientMcpMethodHeader_tools_call: methodHeader('tools/call'),
        ClientMcpNameHeader_tools_call: () => {
          const names = calls('tools/call').map(({ headers, rpc }) => [
            headers.get('mcp-name'),
            rpc.name,
          ])
          return (
            (names.length === 2 && names.every(([header, body]) => header === body)) ||
            `Mcp-Name and params.name: ${JSON.stringify(names)}`
          )
        },
      }
    }
    case 'http-custom-headers': {
      const absent = (tool: string, header: string) =>
        onCall(sent, tool, (call) => {
          const value = call.headers.get(header)
          return value === null || `unexpected ${header}: '${value}'`
        })
      return {
        ClientSupportsCustomHeaders: onCall(
          sent,
          'test_custom_headers',
          (call) =>
            [...call.headers.keys()].some((each) => each.startsWith('mcp-param-')) ||
            'no Mcp-Param-* header',
        ),
        ...Object.fromEntries(
          MIRRORED.map(([header, key, type]) => [
            `ClientCustomHeader_${header}`,
            onCall(sent, 'test_custom_headers', ({ headers, rpc }) => {
              const problem = paramHeaderProblem(
                headers.get(`mcp-param-${header.toLowerCase()}`),
                rpc.arguments?.[key],
                type,
              )
              return problem ?? true
            }),
          ]),
        ),
        ClientCustomHeaderNoMirrorNumber: absent('test_custom_headers', 'mcp-param-floatval'),
        ClientCustomHeaderNoMirrorUnannotated: absent('test_custom_headers', 'mcp-param-query'),
        ClientCustomHeaderOmitNull: absent('test_custom_headers_null', 'mcp-param-verbose'),
      }
    }
    case 'http-invalid-tool-headers': {
      const called = new Set(calls('tools/call').map(({ rpc }) => rpc.name))
      return {
        ClientInvalidToolHeadersToolsList: () =>
          calls('tools/list').length > 0 || 'Client did not send a tools/list request.',
        ClientKeepsValidTool: () => called.has('valid_tool') || "Client did not call 'valid_tool'.",
        ...Object.fromEntries(
          Object.keys(INVALID_HEADER_CHECKS).map((tool) => [
            `ClientRejectsInvalidTool_${tool}`,
            () => !called.has(tool) || `Client called '${tool}'`,
          ]),
        ),
      }
    }
    case 'json-schema-ref-no-deref': {
      const canary = sent.filter(({ url }) => url.pathname === CANARY_PATH)
      return {
        NoNetworkRefDereference: () =>
          calls('tools/list').length === 0
            ? 'Client did not call tools/list'
            : canary.length === 0 ||
              `Canary URL ${CANARY_PATH} was fetched ${canary.length} time(s)`,
      }
    }
    default:
      return {}
  }
}

/**
 * The checks the sep-2322 mock records (`request-state.test.ts`), read from the exchanges: the
 * echo tool's retry carries the `requestState` its first answer sent, under another id; the
 * no-state tool's retry carries none; the unrelated tool carries neither; the answer without
 * `resultType` is never retried.
 */
function requestStateVerdicts(sent: readonly Sent[]): Record<string, () => true | string> {
  const callsOf = (name: string) =>
    sent.filter(({ rpc }) => rpc.method === 'tools/call' && rpc.name === name)
  const echo = callsOf('test_mrtr_echo_state')
  const noState = callsOf('test_mrtr_no_state')
  const unrelated = callsOf('test_mrtr_unrelated')
  const noResultType = callsOf('test_mrtr_no_result_type')
  const retryOf = (list: readonly Sent[]) => list.find(({ rpc }) => 'inputResponses' in rpc.params)
  const firstOf = (list: readonly Sent[]) =>
    list.find(({ rpc }) => !('inputResponses' in rpc.params))
  const stateSent = (first: Sent | undefined) => {
    const answer = isRecord(first?.answer) ? first.answer.result : undefined
    return isRecord(answer) ? answer.requestState : undefined
  }
  return {
    MRTRClientRequestStateEchoed: () => {
      const retry = retryOf(echo)
      if (retry === undefined) return 'Tool was not called by client or MRTR flow not completed'
      const state = retry.rpc.params.requestState
      if (state === undefined) return 'Client did not include requestState in retry'
      return (
        state === stateSent(firstOf(echo)) ||
        'requestState was not echoed back exactly — clients MUST NOT inspect, parse, or modify it'
      )
    },
    MRTRClientJsonRpcIdDifferent: () => {
      const retry = retryOf(echo)
      const first = firstOf(echo)
      if (retry === undefined || first === undefined) return 'MRTR flow not completed'
      return (
        retry.rpc.id !== first.rpc.id ||
        `JSON-RPC id is the same on retry (${String(retry.rpc.id)}) — MUST be different`
      )
    },
    MRTRClientNoStateOmitted: () => {
      const retry = retryOf(noState)
      if (retry === undefined) return 'Tool was not called by client or MRTR flow not completed'
      return (
        !('requestState' in retry.rpc.params) ||
        'Client included requestState but server did not send one — MUST NOT include it'
      )
    },
    MRTRClientParallelIsolation: () => {
      if (unrelated.length === 0) return 'Tool was not called by client'
      return (
        unrelated.every(
          ({ rpc }) => !('inputResponses' in rpc.params) && !('requestState' in rpc.params),
        ) || "Unrelated tool call included inputResponses or requestState from another tool's flow"
      )
    },
    DefaultResultTypeComplete: () => {
      if (noResultType.length === 0) return 'Tool was not called by client'
      return (
        (noResultType.length === 1 && retryOf(noResultType) === undefined) ||
        'Client retried with inputResponses even though the result had no resultType (should default to complete)'
      )
    },
  }
}

type ScenarioFile = { readonly scenario?: unknown; readonly exchanges?: unknown }

/** The failed asserted checks of one scenario file, each named. */
export function scenarioProblems(fixture: ScenarioFile): string[] {
  if (typeof fixture.scenario !== 'string' || !Array.isArray(fixture.exchanges)) {
    return ['no scenario or exchanges']
  }
  const sent = (fixture.exchanges as Exchange[]).map(sentOf)
  return failedChecks(scenario(fixture.scenario).checks, verdictsOf(fixture.scenario, sent))
}

/** The MCP scenario files on disk whose exchanges fail a check of their scenario. */
export async function mcpProblems(repository: string): Promise<string[]> {
  const names = await readdir(join(repository, MCP_SCENARIOS)).catch(() => [])
  const problems: string[] = []
  for (const name of names.filter((each) => each.endsWith('.json')).sort()) {
    const path = `${MCP_SCENARIOS}/${name}`
    let fixture: ScenarioFile
    try {
      fixture = JSON.parse(await readFile(join(repository, path), 'utf8'))
    } catch {
      problems.push(`${path}: not JSON`)
      continue
    }
    for (const problem of scenarioProblems(fixture)) problems.push(`${path}: ${problem}`)
  }
  return problems
}
