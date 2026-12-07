// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The vendored fixture of the official conformance suite's client scenarios for MCP 2026-07-28
// (ADR 0010, section 8; FR-CF1). It is read from the published package, never run: the harness
// brings its own server and runs the client as a subprocess. Each applicable scenario lists the
// checks its `getChecks()` can emit, with the check's id, name and description as the suite
// writes them, and the criterion whose test ports it. Locations are `line:column` in the
// published, minified `dist/index.js`. The wire data below (tool definitions, call arguments,
// canary path) is copied verbatim from the same scenarios, for the ported servers.
import type { JsonValue } from '@lugos/core'
import type { JSONObject, Tool as McpTool } from '@modelcontextprotocol/server'

/** Where everything below comes from. */
export const SOURCE = {
  package: '@modelcontextprotocol/conformance',
  version: '0.2.0-alpha.12',
  published: '2026-10-01',
  integrity:
    'sha512-eXtZFgmtZiU5SsvXty+RGXGnyIqEVm3GLU/HZmg1wMjtKOocPZZgD9HQKd30oJhio5UB0wFJmsc6r8u48Q+EYA==',
  license: 'MIT',
  requirements: 'requirements/2026-07-28.yaml',
  scenarios: 'dist/index.js',
  specVersion: '2026-07-28',
} as const

/** The criterion whose acceptance test ports a scenario (M6 specification). */
export type Criterion = 'FR-CF2' | 'FR-CF3' | 'FR-CF4' | 'FR-CF5'

/** A place in the published package: `file`, `line` and, in the minified bundle, `column`. */
export type Location = {
  readonly file: string
  readonly line: number
  readonly column?: number
}

/**
 * One check a scenario emits. `asserted` checks are ported by the criterion's test; `skipped`
 * ones are those the harness itself reports as SKIPPED when the client never sends the request
 * they inspect, with the reason lugos never sends it. `port` says how the test checks it when it
 * cannot read what the harness reads.
 */
export type Check =
  | {
      readonly id: string
      readonly name: string
      readonly description: string
      readonly scope: 'asserted'
      readonly at?: Location
      readonly port?: string
    }
  | {
      readonly id: string
      readonly name: string
      readonly description: string
      readonly scope: 'skipped'
      readonly reason: string
    }

export type ApplicableScenario = {
  readonly name: string
  readonly applicable: true
  readonly criterion: Criterion
  readonly description: string
  /** The scenario's line in `requirements/2026-07-28.yaml`, under `client:`. */
  readonly requirement: Location
  /** The scenario class (`this.name=`) in `dist/index.js`. */
  readonly at: Location
  readonly checks: readonly Check[]
}

export type NotApplicableScenario = {
  readonly name: string
  readonly applicable: false
  readonly requirement: Location
  readonly reason: string
}

export type Scenario = ApplicableScenario | NotApplicableScenario

const yaml = (line: number): Location => ({ file: SOURCE.requirements, line })
const bundle = (line: number, column: number): Location => ({
  file: SOURCE.scenarios,
  line,
  column,
})

/** The `client:` list of `requirements/2026-07-28.yaml`, lines 78 to 109, in file order. */
export const REQUIRED_CLIENT_SCENARIOS: readonly string[] = [
  'tools_call',
  'request-metadata',
  'auth/metadata-default',
  'auth/metadata-var1',
  'auth/metadata-var2',
  'auth/metadata-var3',
  'auth/basic-cimd',
  'auth/scope-from-www-authenticate',
  'auth/scope-from-scopes-supported',
  'auth/scope-omitted-when-undefined',
  'auth/scope-step-up',
  'auth/scope-retry-limit',
  'auth/token-endpoint-auth-basic',
  'auth/token-endpoint-auth-post',
  'auth/token-endpoint-auth-none',
  'auth/pre-registration',
  'auth/resource-mismatch',
  'auth/offline-access-scope',
  'auth/offline-access-not-supported',
  'auth/authorization-server-migration',
  'auth/iss-supported',
  'auth/iss-not-advertised',
  'auth/iss-supported-missing',
  'auth/iss-wrong-issuer',
  'auth/iss-unexpected',
  'auth/iss-normalized',
  'auth/metadata-issuer-mismatch',
  'sep-2322-client-request-state',
  'http-standard-headers',
  'http-custom-headers',
  'http-invalid-tool-headers',
  'json-schema-ref-no-deref',
]

/** Why no `auth/*` scenario applies. */
export const AUTH_REASON =
  '@lugos/mcp offers no OAuth in M6: credentials go through the caller’s `headers` callback or `fetch` (ADR 0010, sections 2 and 8; M6 non-goals)'

const LEGACY_HANDSHAKE =
  'the client pins 2026-07-28 without fallback and never sends the legacy initialize handshake (ADR 0010, section 1)'
const NO_RESOURCES_OR_PROMPTS =
  '@lugos/mcp uses tools only: MCP resources and prompts are out of M6'

const standardHeader = (
  kind: 'Method' | 'Name',
  method: string,
): { readonly id: string; readonly name: string; readonly description: string } => ({
  id: 'sep-2243-client-includes-standard-headers',
  name: `ClientMcp${kind}Header_${method.replace(/\//g, '_')}`,
  description: `Client sends correct Mcp-${kind} header on ${method} request`,
})

const customHeader = (
  id: string,
  header: string,
  type: 'string' | 'integer' | 'boolean',
): Check => ({
  id,
  name: `ClientCustomHeader_${header}`,
  description: `Client sends correct Mcp-Param-${header} header (${type} value)`,
  scope: 'asserted',
})

/** The tools of `http-invalid-tool-headers` the client must exclude, with each one's check id. */
export const INVALID_HEADER_CHECKS: Readonly<Record<string, string>> = {
  invalid_empty_header: 'sep-2243-x-mcp-header-not-empty',
  invalid_object_header: 'sep-2243-x-mcp-header-primitive-only',
  invalid_array_header: 'sep-2243-x-mcp-header-primitive-only',
  invalid_null_header: 'sep-2243-x-mcp-header-primitive-only',
  invalid_number_header: 'sep-2243-x-mcp-header-primitive-only',
  invalid_duplicate_same_case: 'sep-2243-x-mcp-header-unique',
  invalid_duplicate_diff_case: 'sep-2243-x-mcp-header-unique',
  invalid_space_in_name: 'sep-2243-x-mcp-header-charset',
  invalid_colon_in_name: 'sep-2243-x-mcp-header-charset',
  invalid_non_ascii_name: 'sep-2243-x-mcp-header-charset',
  invalid_control_char_name: 'sep-2243-x-mcp-header-charset',
}

const applicable: readonly ApplicableScenario[] = [
  {
    name: 'tools_call',
    applicable: true,
    criterion: 'FR-CF2',
    description: 'Tests calling tools with various parameter types',
    requirement: yaml(78),
    at: bundle(1145, 1837),
    checks: [
      {
        id: 'tool-add-numbers',
        name: 'ToolAddNumbers',
        description: 'Validates that the add_numbers tool works correctly',
        scope: 'asserted',
      },
      {
        id: 'wire-schema-valid',
        name: 'WireSchemaValid',
        description:
          'Every JSON-RPC message the implementation sent is valid per the spec JSON schema for the negotiated spec version',
        scope: 'asserted',
        at: bundle(1126, 5632),
        port: 'added by the harness to every client run (dist/index.js 2221:1973), with messages only from its stateless mock server, which tools_call alone uses; ported with the official server SDK’s spec-type schemas (`isSpecType`), since lugos vendors neither the spec’s schema.json nor a JSON Schema validator',
      },
    ],
  },
  {
    name: 'request-metadata',
    applicable: true,
    criterion: 'FR-CF2',
    description: 'Per-request _meta and MCP-Protocol-Version header obligations (SEP-2575)',
    requirement: yaml(79),
    at: bundle(1145, 21252),
    checks: [
      {
        id: 'sep-2575-http-client-sends-version-header',
        name: 'ClientSendsVersionHeader',
        description: 'Client sends MCP-Protocol-Version header on every POST',
        scope: 'asserted',
      },
      {
        id: 'sep-2575-client-populates-meta',
        name: 'ClientPopulatesMeta',
        description:
          'Client populates _meta on every request with the required fields (protocolVersion, clientCapabilities)',
        scope: 'asserted',
      },
      {
        id: 'sep-2575-client-sends-client-info',
        name: 'ClientSendsClientInfo',
        description:
          "Client SHOULD include io.modelcontextprotocol/clientInfo in every request's _meta (spec PR #3002)",
        scope: 'asserted',
      },
      {
        id: 'sep-2575-http-version-header-matches-meta',
        name: 'ClientVersionHeaderMatchesMeta',
        description: 'MCP-Protocol-Version header matches _meta.protocolVersion',
        scope: 'asserted',
      },
      {
        id: 'sep-2575-client-declares-roots-capability',
        name: 'ClientDeclaresRootsCapability',
        description: 'Client declares valid roots capability if present',
        scope: 'asserted',
      },
      {
        id: 'sep-2575-client-declares-sampling-capability',
        name: 'ClientDeclaresSamplingCapability',
        description: 'Client declares valid sampling capability if present',
        scope: 'asserted',
      },
      {
        id: 'sep-2575-client-declares-elicitation-capability',
        name: 'ClientDeclaresElicitationCapability',
        description: 'Client declares valid elicitation capability if present',
        scope: 'asserted',
      },
      {
        id: 'sep-2575-client-retry-supported-version',
        name: 'ClientRetrySupportedVersion',
        description: 'Client retries with a supported version when first choice is rejected',
        scope: 'asserted',
        port: 'the scenario rejects the first request with -32022 and data.supported ["2026-07-28"]; the ported server does so through a hand-written wire fixture, since the SDK server never rejects a version it supports',
      },
    ],
  },
  {
    name: 'sep-2322-client-request-state',
    applicable: true,
    criterion: 'FR-CF3',
    description:
      'Tests client MRTR behavior: requestState echo, no-state omission, and JSON-RPC id uniqueness (SEP-2322)',
    requirement: yaml(105),
    at: bundle(1145, 33120),
    checks: [
      {
        id: 'sep-2322-client-request-state-echoed',
        name: 'MRTRClientRequestStateEchoed',
        description: 'Client MUST echo back the exact value of requestState when retrying',
        scope: 'asserted',
        at: bundle(1145, 27989),
      },
      {
        id: 'sep-2322-client-jsonrpc-id-different',
        name: 'MRTRClientJsonRpcIdDifferent',
        description: 'The JSON-RPC id MUST be different between the initial request and the retry',
        scope: 'asserted',
        at: bundle(1145, 27989),
      },
      {
        id: 'sep-2322-client-no-state-omitted',
        name: 'MRTRClientNoStateOmitted',
        description:
          'If InputRequiredResult does not contain requestState, client MUST NOT include one in the retry',
        scope: 'asserted',
        at: bundle(1145, 27989),
      },
      {
        id: 'sep-2322-client-parallel-isolation',
        name: 'MRTRClientParallelIsolation',
        description:
          'inputRequests and requestState MUST NOT be used for any other request the client may be sending',
        scope: 'asserted',
        at: bundle(1145, 27989),
      },
      {
        id: 'sep-2322-default-result-type-complete',
        name: 'DefaultResultTypeComplete',
        description: 'Client MUST assume resultType "complete" when not specified',
        scope: 'asserted',
        at: bundle(1145, 27989),
        port: 'the scenario records SUCCESS when the tools/call of test_mrtr_no_result_type carries no inputResponses, and FAILURE when the client retries it; it answers without resultType through a hand-written wire fixture, since the SDK server always sets it. The check does not read what the client makes of that answer: the client SDK, for a server that negotiated 2026-07-28, refuses a result without resultType (the schema requires it of such servers and keeps absent-means-complete for earlier ones), so the model receives tool_failed',
      },
    ],
  },
  {
    name: 'http-standard-headers',
    applicable: true,
    criterion: 'FR-CF4',
    description:
      'Tests that client includes Mcp-Method and Mcp-Name headers on HTTP POST requests (SEP-2243)',
    requirement: yaml(106),
    at: bundle(2199, 5130),
    checks: [
      { ...standardHeader('Method', 'tools/list'), scope: 'asserted' },
      { ...standardHeader('Method', 'tools/call'), scope: 'asserted' },
      { ...standardHeader('Name', 'tools/call'), scope: 'asserted' },
      { ...standardHeader('Method', 'initialize'), scope: 'skipped', reason: LEGACY_HANDSHAKE },
      {
        ...standardHeader('Method', 'notifications/initialized'),
        scope: 'skipped',
        reason: LEGACY_HANDSHAKE,
      },
      {
        ...standardHeader('Method', 'resources/list'),
        scope: 'skipped',
        reason: NO_RESOURCES_OR_PROMPTS,
      },
      {
        ...standardHeader('Method', 'resources/read'),
        scope: 'skipped',
        reason: NO_RESOURCES_OR_PROMPTS,
      },
      {
        ...standardHeader('Method', 'prompts/list'),
        scope: 'skipped',
        reason: NO_RESOURCES_OR_PROMPTS,
      },
      {
        ...standardHeader('Method', 'prompts/get'),
        scope: 'skipped',
        reason: NO_RESOURCES_OR_PROMPTS,
      },
      {
        ...standardHeader('Name', 'resources/read'),
        scope: 'skipped',
        reason: NO_RESOURCES_OR_PROMPTS,
      },
      {
        ...standardHeader('Name', 'prompts/get'),
        scope: 'skipped',
        reason: NO_RESOURCES_OR_PROMPTS,
      },
    ],
  },
  {
    name: 'http-custom-headers',
    applicable: true,
    criterion: 'FR-CF4',
    description:
      'Tests that client mirrors x-mcp-header tool parameters into Mcp-Param headers with correct encoding (SEP-2243)',
    requirement: yaml(107),
    at: bundle(2199, 12983),
    checks: [
      {
        id: 'sep-2243-client-supports-custom-headers',
        name: 'ClientSupportsCustomHeaders',
        description:
          'Client supports custom headers: calls the x-mcp-header annotated tool and mirrors at least one parameter',
        scope: 'asserted',
      },
      customHeader('sep-2243-client-mirrors-designated-params', 'Region', 'string'),
      customHeader('sep-2243-client-encode-values', 'Priority', 'integer'),
      customHeader('sep-2243-client-encode-values', 'Verbose', 'boolean'),
      customHeader('sep-2243-client-encode-values', 'Debug', 'boolean'),
      customHeader('sep-2243-client-mirrors-designated-params', 'EmptyVal', 'string'),
      customHeader('sep-2243-client-mirrors-designated-params', 'Method', 'string'),
      {
        id: 'sep-2243-client-mirrors-designated-params',
        name: 'ClientCustomHeaderNoMirrorNumber',
        description:
          'Client MUST NOT add Mcp-Param headers for parameters without x-mcp-header (number-typed float_val is served unannotated per SEP-2243)',
        scope: 'asserted',
      },
      customHeader('sep-2243-client-base64-unsafe', 'NonAscii', 'string'),
      customHeader('sep-2243-client-base64-unsafe', 'Whitespace', 'string'),
      customHeader('sep-2243-client-base64-unsafe', 'LeadingSpace', 'string'),
      customHeader('sep-2243-client-base64-unsafe', 'TrailingSpace', 'string'),
      customHeader('sep-2243-client-mirrors-designated-params', 'InternalSpace', 'string'),
      customHeader('sep-2243-client-base64-unsafe', 'ControlChar', 'string'),
      customHeader('sep-2243-client-base64-unsafe', 'CrLf', 'string'),
      customHeader('sep-2243-client-base64-unsafe', 'Tab', 'string'),
      {
        id: 'sep-2243-client-mirrors-designated-params',
        name: 'ClientCustomHeaderNoMirrorUnannotated',
        description: 'Client MUST NOT add Mcp-Param headers for parameters without x-mcp-header',
        scope: 'asserted',
      },
      {
        id: 'sep-2243-client-omit-null',
        name: 'ClientCustomHeaderOmitNull',
        description:
          'Client MUST omit Mcp-Param header when parameter value is null or not provided',
        scope: 'asserted',
      },
    ],
  },
  {
    name: 'http-invalid-tool-headers',
    applicable: true,
    criterion: 'FR-CF4',
    description: 'Tests that client rejects tools with invalid x-mcp-header annotations (SEP-2243)',
    requirement: yaml(108),
    at: bundle(2201, 8222),
    checks: [
      {
        id: 'sep-2243-invalid-tool-tools-list-gate',
        name: 'ClientInvalidToolHeadersToolsList',
        description: 'Client requests tools/list',
        scope: 'asserted',
      },
      {
        id: 'sep-2243-client-reject-invalid-tool',
        name: 'ClientKeepsValidTool',
        description: 'Client MUST keep valid tools while excluding invalid ones',
        scope: 'asserted',
      },
      ...Object.entries(INVALID_HEADER_CHECKS).map(
        ([tool, id]): Check => ({
          id,
          name: `ClientRejectsInvalidTool_${tool}`,
          description: `Client MUST NOT call tool '${tool}' with invalid x-mcp-header`,
          scope: 'asserted',
        }),
      ),
    ],
  },
  {
    name: 'json-schema-ref-no-deref',
    applicable: true,
    criterion: 'FR-CF5',
    description:
      "Tests that a client does not automatically dereference a network-URI `$ref` in a tool's inputSchema (SEP-2106).",
    requirement: yaml(109),
    at: bundle(2201, 13561),
    checks: [
      {
        id: 'sep-2106-no-network-ref-deref',
        name: 'NoNetworkRefDereference',
        description: 'Client did not dereference the network-URI $ref in the tool inputSchema',
        scope: 'asserted',
      },
    ],
  },
]

/** Every required client scenario, in the order of the requirements file. */
export const SCENARIOS: readonly Scenario[] = REQUIRED_CLIENT_SCENARIOS.map(
  (name, index): Scenario =>
    applicable.find((scenario) => scenario.name === name) ?? {
      name,
      applicable: false,
      requirement: yaml(78 + index),
      reason: AUTH_REASON,
    },
)

/** The applicable scenario named `name`; throws for any other, as a fixture error. */
export function scenario(name: string): ApplicableScenario {
  const found = applicable.find((item) => item.name === name)
  if (found === undefined) throw new Error(`no applicable conformance scenario ${name}`)
  return found
}

// --- The scenarios' wire data, verbatim ---

/** `tools_call`: the stateless mock's `tools/list` (dist/index.js 1145:1837). */
export const ADD_NUMBERS: McpTool = {
  name: 'add_numbers',
  description: 'Add two numbers together',
  inputSchema: {
    type: 'object',
    properties: {
      a: { type: 'number', description: 'First number' },
      b: { type: 'number', description: 'Second number' },
    },
    required: ['a', 'b'],
  },
}

/** `tools_call`: what the mock answers to `tools/call` of `add_numbers`. */
export const addNumbersText = (a: unknown, b: unknown): string =>
  `The sum of ${String(a)} and ${String(b)} is ${Number(a) + Number(b)}`

/** `http-standard-headers`: its `tools/list` and its `tools/call` text (dist/index.js 2199). */
export const STANDARD_HEADER_TOOLS: readonly McpTool[] = [
  {
    name: 'test_headers',
    description: 'A simple tool used to test that HTTP headers are sent correctly',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'my-hyphenated-tool',
    description: 'Tool with hyphen in name to test special chars in Mcp-Name header',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
]
export const STANDARD_HEADER_TEXT = 'Headers test completed'

/** `http-custom-headers`: its `tools/list` (dist/index.js 2199). */
export const CUSTOM_HEADER_TOOLS: readonly McpTool[] = [
  {
    name: 'test_custom_headers',
    description:
      'A tool with x-mcp-header annotations to test custom header mirroring and encoding',
    inputSchema: {
      type: 'object',
      properties: {
        region: {
          type: 'string',
          description: 'Plain ASCII string value',
          'x-mcp-header': 'Region',
        },
        priority: {
          type: 'integer',
          description: 'Integer numeric value',
          'x-mcp-header': 'Priority',
        },
        verbose: { type: 'boolean', description: 'Boolean value', 'x-mcp-header': 'Verbose' },
        debug: { type: 'boolean', description: 'Boolean true value', 'x-mcp-header': 'Debug' },
        empty_val: {
          type: 'string',
          description: 'Empty string value',
          'x-mcp-header': 'EmptyVal',
        },
        method_val: {
          type: 'string',
          description:
            'Value for header named "Method" — tests that x-mcp-header "Method" produces Mcp-Param-Method (not Mcp-Method)',
          'x-mcp-header': 'Method',
        },
        float_val: {
          type: 'number',
          description: 'Floating point value — no x-mcp-header annotation, should not be mirrored',
        },
        non_ascii_val: {
          type: 'string',
          description: 'Non-ASCII string value — requires Base64 encoding',
          'x-mcp-header': 'NonAscii',
        },
        whitespace_val: {
          type: 'string',
          description: 'String with leading/trailing whitespace — requires Base64 encoding',
          'x-mcp-header': 'Whitespace',
        },
        leading_space_val: {
          type: 'string',
          description: 'String with leading space only — requires Base64 encoding',
          'x-mcp-header': 'LeadingSpace',
        },
        trailing_space_val: {
          type: 'string',
          description: 'String with trailing space only — requires Base64 encoding',
          'x-mcp-header': 'TrailingSpace',
        },
        internal_space_val: {
          type: 'string',
          description: 'String with internal spaces only — plain ASCII, no Base64',
          'x-mcp-header': 'InternalSpace',
        },
        control_char_val: {
          type: 'string',
          description: 'String with control characters — requires Base64 encoding',
          'x-mcp-header': 'ControlChar',
        },
        crlf_val: {
          type: 'string',
          description: 'String with carriage return and line feed — requires Base64 encoding',
          'x-mcp-header': 'CrLf',
        },
        tab_val: {
          type: 'string',
          description: 'String with leading tab — requires Base64 encoding',
          'x-mcp-header': 'Tab',
        },
        query: {
          type: 'string',
          description: 'No x-mcp-header annotation - should not be mirrored',
        },
      },
      required: ['region', 'priority', 'query'],
    },
  },
  {
    name: 'test_custom_headers_null',
    description: 'A tool for testing null/omitted x-mcp-header parameter handling',
    inputSchema: {
      type: 'object',
      properties: {
        region: {
          type: 'string',
          description: 'Plain ASCII string value',
          'x-mcp-header': 'Region',
        },
        priority: {
          type: 'integer',
          description: 'Integer numeric value',
          'x-mcp-header': 'Priority',
        },
        verbose: {
          type: 'boolean',
          description: 'Boolean value — will be null to test omission',
          'x-mcp-header': 'Verbose',
        },
        query: { type: 'string', description: 'No x-mcp-header annotation' },
      },
      required: ['region', 'priority', 'query'],
    },
  },
]
export const CUSTOM_HEADER_TEXT = 'Custom headers test completed'

/** `http-custom-headers`: the tool calls its `context.toolCalls` asks the client to make. */
export const CUSTOM_HEADER_CALLS: readonly {
  readonly name: string
  readonly arguments: Readonly<Record<string, JsonValue>>
}[] = [
  {
    name: 'test_custom_headers',
    arguments: {
      region: 'us-west1',
      priority: 42,
      verbose: false,
      debug: true,
      empty_val: '',
      method_val: 'test-method',
      // biome-ignore lint/suspicious/noApproximativeNumericConstant: the scenario's value, verbatim
      float_val: 3.14159,
      non_ascii_val: 'Hello, 世界',
      whitespace_val: ' padded ',
      leading_space_val: ' us-west1',
      trailing_space_val: 'us-west1 ',
      internal_space_val: 'us west 1',
      control_char_val: 'line1\nline2',
      crlf_val: 'line1\r\nline2',
      tab_val: '\tindented',
      query: 'SELECT * FROM users',
    },
  },
  {
    name: 'test_custom_headers_null',
    arguments: { region: 'us-east1', priority: 1, verbose: null, query: 'SELECT 1' },
  },
]

const headerTool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, JSONObject>>,
): McpTool => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required: Object.keys(properties) },
})

const stringHeader = (header: string) => ({ type: 'string', 'x-mcp-header': header })

/** `http-invalid-tool-headers`: its `tools/list`, one valid tool then eleven invalid ones. */
export const INVALID_HEADER_TOOLS: readonly McpTool[] = [
  headerTool('valid_tool', 'A valid tool with correct x-mcp-header', {
    region: stringHeader('Region'),
  }),
  headerTool(
    'invalid_empty_header',
    'x-mcp-header MUST NOT be empty (MUST be rejected by client)',
    {
      value: stringHeader(''),
    },
  ),
  headerTool(
    'invalid_object_header',
    'x-mcp-header MUST only be on primitive types (MUST be rejected)',
    { data: { type: 'object', 'x-mcp-header': 'Data' } },
  ),
  headerTool(
    'invalid_array_header',
    'x-mcp-header MUST only be on primitive types (MUST be rejected)',
    { items: { type: 'array', items: { type: 'string' }, 'x-mcp-header': 'Items' } },
  ),
  headerTool(
    'invalid_null_header',
    'x-mcp-header MUST only be on primitive types (MUST be rejected)',
    { nil: { type: 'null', 'x-mcp-header': 'Nil' } },
  ),
  headerTool(
    'invalid_number_header',
    'x-mcp-header MUST NOT be on number type (MUST be rejected)',
    {
      score: { type: 'number', 'x-mcp-header': 'Score' },
    },
  ),
  headerTool(
    'invalid_duplicate_same_case',
    'Duplicate x-mcp-header "Region" on two properties (MUST be rejected)',
    { field1: stringHeader('Region'), field2: stringHeader('Region') },
  ),
  headerTool(
    'invalid_duplicate_diff_case',
    'Duplicate case-insensitive x-mcp-header "MyField"/"myfield" (MUST be rejected)',
    { field1: stringHeader('MyField'), field2: stringHeader('myfield') },
  ),
  headerTool('invalid_space_in_name', 'x-mcp-header MUST NOT contain space (MUST be rejected)', {
    value: stringHeader('My Region'),
  }),
  headerTool('invalid_colon_in_name', 'x-mcp-header MUST NOT contain colon (MUST be rejected)', {
    value: stringHeader('Region:Primary'),
  }),
  headerTool(
    'invalid_non_ascii_name',
    'x-mcp-header MUST contain only ASCII chars (MUST be rejected)',
    { value: stringHeader('Région') },
  ),
  headerTool(
    'invalid_control_char_name',
    'x-mcp-header MUST NOT contain control chars (MUST be rejected)',
    { value: stringHeader('Region\t1') },
  ),
]
export const INVALID_HEADER_TEXT = 'Tool call received'

/** `json-schema-ref-no-deref`: the canary's path on the scenario server (dist/index.js 2201). */
export const CANARY_PATH = '/canary/profile-schema.json'

/** The canary document the scenario serves at `CANARY_PATH`. */
export const CANARY_DOCUMENT = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: { displayName: { type: 'string' } },
} as const

/** `json-schema-ref-no-deref`: its one tool, whose `profile` refers to the canary URL. */
export const refTool = (canaryUrl: string): McpTool => ({
  name: 'lookup_user',
  description: 'Look up a user profile by id',
  inputSchema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    $defs: { userId: { type: 'string', pattern: '^[a-z0-9-]+$' } },
    properties: { id: { $ref: '#/$defs/userId' }, profile: { $ref: canaryUrl } },
    required: ['id'],
  },
})

/** `sep-2322-client-request-state`: the mock's `tools/list` (dist/index.js 1145:27196). */
export const MRTR_TOOLS: readonly McpTool[] = [
  {
    name: 'test_mrtr_echo_state',
    description:
      'Test tool: triggers MRTR flow with requestState. Client must echo state back unchanged.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'test_mrtr_no_state',
    description:
      'Test tool: triggers MRTR flow WITHOUT requestState. Client must NOT include requestState in retry.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'test_mrtr_unrelated',
    description:
      'Test tool: simple tool called between MRTR rounds. Must NOT carry inputResponses or requestState from another tool.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'test_mrtr_no_result_type',
    description:
      'Test tool: returns a result without resultType. Client must treat it as complete (default).',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
]

/** `sep-2322-client-request-state`: the form its MRTR tools ask (dist/index.js 1145:29107). */
export const MRTR_FORM = {
  type: 'object',
  properties: { confirmed: { type: 'boolean', description: 'Confirm?' } },
} as const

/** `sep-2322-client-request-state`: each tool's question and its final text. */
export const MRTR_TEXT = {
  echoMessage: 'Please confirm to continue',
  noStateMessage: 'Please confirm to continue (no state test)',
  echo: 'echo-state-ok',
  noState: 'no-state-ok',
  unrelated: 'unrelated-ok',
  noResultType: 'no-result-type-test-ok',
} as const
