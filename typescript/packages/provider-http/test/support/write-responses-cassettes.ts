// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Writes the hand-written Open Responses cassettes, offline:
// `bun packages/provider-http/test/support/write-responses-cassettes.ts`.
// Requests and event streams are written here by hand in the Open Responses 2026-04-24 wire
// format (ADR 0011, section 5), with short ids; the model under test never writes them. Every
// cassette is checked against the pinned schema excerpt by FR-OR2.
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
type JsonObject = { readonly [key: string]: Json }

const root = fileURLToPath(new URL('../cassettes', import.meta.url))
const url = 'https://api.example.invalid/v1/responses'
const CREATED_AT = 1764662400

// Requests.

const system = (content: string): JsonObject => ({ type: 'message', role: 'system', content })
const user = (text: string): JsonObject => ({
  type: 'message',
  role: 'user',
  content: [{ type: 'input_text', text }],
})
const assistant = (text: string): JsonObject => ({
  type: 'message',
  role: 'assistant',
  content: [{ type: 'output_text', text }],
})
const functionCall = (callId: string, name: string, args: string): JsonObject => ({
  type: 'function_call',
  call_id: callId,
  name,
  arguments: args,
})
const functionOutput = (callId: string, output: string): JsonObject => ({
  type: 'function_call_output',
  call_id: callId,
  output,
})
const objectOf = (key: string): JsonObject => ({
  type: 'object',
  properties: { [key]: { type: 'string' } },
  required: [key],
})
const tool = (name: string, description: string, parameters: JsonObject): JsonObject => ({
  type: 'function',
  name,
  description,
  parameters,
  strict: false,
})
const weather = tool('get_weather', 'The current weather in a city.', objectOf('city'))
const time = tool('get_time', 'The current time in a time zone.', objectOf('tz'))

const body = (input: readonly Json[], options: JsonObject = {}): JsonObject => ({
  model: 'm',
  input,
  ...options,
  stream: true,
  store: false,
})

const textRequest = body([system('You are terse.'), user('Say hello.')])
const toolsRequest = body([user('Weather and time in Paris?')], {
  tools: [weather, time],
  tool_choice: 'auto',
})

// Responses and events.

type Usage = { readonly input: number; readonly output: number }

/** The response resource of the 2026-04-24 schema, echoing the request's options. */
function resource(request: JsonObject, status: string, fields: JsonObject = {}): JsonObject {
  const usage = fields.usage
  return {
    id: 'resp_1',
    object: 'response',
    created_at: CREATED_AT,
    completed_at: status === 'completed' ? CREATED_AT + 1 : null,
    status,
    incomplete_details: null,
    model: 'm',
    previous_response_id: null,
    instructions: null,
    output: [],
    error: null,
    tools: request.tools ?? [],
    tool_choice: request.tool_choice ?? 'auto',
    truncation: 'disabled',
    parallel_tool_calls: true,
    text: { format: { type: 'text' } },
    top_p: 1,
    presence_penalty: 0,
    frequency_penalty: 0,
    top_logprobs: 0,
    temperature: request.temperature ?? 1,
    reasoning: null,
    max_output_tokens: request.max_output_tokens ?? null,
    max_tool_calls: null,
    store: false,
    background: false,
    service_tier: 'default',
    metadata: {},
    safety_identifier: null,
    prompt_cache_key: request.prompt_cache_key ?? null,
    ...fields,
    usage: usage === undefined ? null : usage,
  }
}

const usageOf = ({ input, output }: Usage): JsonObject => ({
  input_tokens: input,
  output_tokens: output,
  total_tokens: input + output,
  input_tokens_details: { cached_tokens: 3 },
  output_tokens_details: { reasoning_tokens: 2 },
})

const outputText = (text: string): JsonObject => ({ type: 'output_text', text, annotations: [] })
const message = (id: string, status: string, content: readonly Json[]): JsonObject => ({
  type: 'message',
  id,
  status,
  role: 'assistant',
  content,
})
const functionItem = (
  id: string,
  callId: string,
  name: string,
  args: string,
  status: string,
): JsonObject => ({ type: 'function_call', id, call_id: callId, name, arguments: args, status })

/** One event without its sequence number, which `stream` adds. */
type Event = JsonObject & { readonly type: string }

const created = (request: JsonObject): Event => ({
  type: 'response.created',
  response: resource(request, 'in_progress'),
})
const inProgress = (request: JsonObject): Event => ({
  type: 'response.in_progress',
  response: resource(request, 'in_progress'),
})
const itemAdded = (index: number, item: JsonObject): Event => ({
  type: 'response.output_item.added',
  output_index: index,
  item,
})
const itemDone = (index: number, item: JsonObject): Event => ({
  type: 'response.output_item.done',
  output_index: index,
  item,
})
const textDelta = (index: number, itemId: string, delta: string): Event => ({
  type: 'response.output_text.delta',
  item_id: itemId,
  output_index: index,
  content_index: 0,
  delta,
})
const argumentsDelta = (index: number, itemId: string, delta: string): Event => ({
  type: 'response.function_call_arguments.delta',
  item_id: itemId,
  output_index: index,
  delta,
})
const completed = (request: JsonObject, output: readonly Json[], usage?: Usage): Event => ({
  type: 'response.completed',
  response: resource(request, 'completed', {
    output,
    ...(usage === undefined ? {} : { usage: usageOf(usage) }),
  }),
})
const incomplete = (request: JsonObject, reason: string, output: readonly Json[]): Event => ({
  type: 'response.incomplete',
  response: resource(request, 'incomplete', {
    incomplete_details: { reason },
    output,
    usage: usageOf({ input: 20, output: 16 }),
  }),
})
const failed = (request: JsonObject, code: string, text: string): Event => ({
  type: 'response.failed',
  response: resource(request, 'failed', { error: { code, message: text } }),
})
const errorEvent = (code: string | null, text: string): Event => ({
  type: 'error',
  error: { type: 'server_error', code, message: text, param: null },
})

const DONE = 'data: [DONE]\n\n'

/** The event-stream body: each event with its `event` field and its sequence number. */
const stream = (events: readonly (Event | string)[]): string => {
  let sequence = 0
  return events
    .map((event) =>
      typeof event === 'string'
        ? event
        : `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: sequence++ })}\n\n`,
    )
    .join('')
}

/** A message item streamed as these text deltas, at `index`. */
function streamedText(index: number, id: string, deltas: readonly string[]): Event[] {
  const text = deltas.join('')
  return [
    itemAdded(index, message(id, 'in_progress', [])),
    ...deltas.map((delta) => textDelta(index, id, delta)),
    itemDone(index, message(id, 'completed', [outputText(text)])),
  ]
}

const textMessage = (id: string, deltas: readonly string[]) =>
  message(id, 'completed', [outputText(deltas.join(''))])

const HELLO = ['Hello', ', ', 'world.']
const helloStream = (request: JsonObject, tail: readonly string[] = []) =>
  stream([
    created(request),
    ...streamedText(0, 'msg_1', HELLO),
    completed(request, [textMessage('msg_1', HELLO)], { input: 12, output: 4 }),
    ...tail,
  ])

// Cassettes.

type Exchange = {
  readonly request: JsonObject
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body: string
}

const SSE = { 'content-type': 'text/event-stream; charset=utf-8' }
const JSON_TYPE = { 'content-type': 'application/json' }

async function write(name: string, exchanges: readonly Exchange[]): Promise<void> {
  const directory = join(root, name)
  await rm(directory, { recursive: true, force: true })
  await mkdir(directory, { recursive: true })
  for (const [index, exchange] of exchanges.entries()) {
    const cassette = {
      request: { method: 'POST', url, headers: {}, body: JSON.stringify(exchange.request) },
      response: {
        status: exchange.status ?? 200,
        headers: exchange.headers ?? SSE,
        body: exchange.body,
      },
    }
    const file = `${String(index + 1).padStart(3, '0')}-post-v1-responses.json`
    await writeFile(join(directory, file), `${JSON.stringify(cassette, null, 2)}\n`)
  }
}

// FR-OR1: the two scenarios of modelPortContract.
const pongRequest = body(
  [system('You are a terse assistant.'), user('Reply with the single word: pong')],
  { max_output_tokens: 16, temperature: 0 },
)
const weatherTool = tool('get_weather', 'Returns the current weather in a city.', {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
  additionalProperties: false,
})
const contractToolRequest = body(
  [system('You are a terse assistant.'), user('What is the weather in Paris?')],
  {
    tools: [weatherTool],
    tool_choice: { type: 'function', name: 'get_weather' },
    max_output_tokens: 64,
    temperature: 0,
  },
)
const parisCall = (status: string, args: string) =>
  functionItem('fc_1', 'call_1', 'get_weather', args, status)

await write('responses-contract/text-reply', [
  {
    request: pongRequest,
    body: stream([
      created(pongRequest),
      ...streamedText(0, 'msg_1', ['pong']),
      completed(pongRequest, [textMessage('msg_1', ['pong'])], { input: 20, output: 1 }),
    ]),
  },
])
await write('responses-contract/tool-call-reply', [
  {
    request: contractToolRequest,
    body: stream([
      created(contractToolRequest),
      itemAdded(0, parisCall('in_progress', '')),
      argumentsDelta(0, 'fc_1', '{"city": '),
      argumentsDelta(0, 'fc_1', '"Paris"}'),
      itemDone(0, parisCall('completed', '{"city": "Paris"}')),
      completed(contractToolRequest, [parisCall('completed', '{"city": "Paris"}')], {
        input: 60,
        output: 9,
      }),
    ]),
  },
])

// FR-OR3: the whole history, in order; an assistant message with only tool calls.
const historyRequest = body([
  system('You are terse.'),
  user('Weather and time in Paris?'),
  assistant('Checking.'),
  functionCall('call_1', 'get_weather', '{"city":"Paris"}'),
  functionCall('call_2', 'get_time', '{"tz":"CET"}'),
  functionOutput('call_1', '{"sky":"clear","temp":18}'),
  functionOutput('call_2', '{"code":"tool_failed","message":"The clock is down."}'),
  functionOutput('call_3', '{"code":"denied","message":"Not allowed."}'),
  user('Thanks. And tomorrow?'),
])
const callsOnlyRequest = body([
  user('Weather?'),
  functionCall('call_4', 'get_weather', '{"city":"Paris"}'),
  functionOutput('call_4', 'sunny'),
])
await write('responses-history', [
  { request: historyRequest, body: helloStream(historyRequest) },
  { request: callsOnlyRequest, body: helloStream(callsOnlyRequest) },
])

// FR-OR4: options.
const askTools = (choice: Json) =>
  body([user('Weather and time in Paris?')], { tools: [weather, time], tool_choice: choice })
const plain = body([user('Weather and time in Paris?')])
const schema = {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
}
const jsonFormat = body([user('Weather and time in Paris?')], {
  text: { format: { type: 'json_schema', name: 'output', schema } },
})
const bounded = body([user('Weather and time in Paris?')], {
  max_output_tokens: 8,
  temperature: 0,
})
const options = [
  askTools('auto'),
  askTools('none'),
  askTools('required'),
  askTools({ type: 'function', name: 'get_weather' }),
  plain,
  jsonFormat,
  bounded,
  plain,
  bounded,
]
await write(
  'responses-options',
  options.map((request) => ({ request, body: helloStream(request) })),
)

// FR-CTX25: a prompt cache key, a caller field sent through `body`.
const cacheKeyRequest = body([system('You are terse.'), user('Say hello.')], {
  prompt_cache_key: 'tenant-42-support',
})
await write('responses-prompt-cache-key', [
  { request: cacheKeyRequest, body: helloStream(cacheKeyRequest, [DONE]) },
])

// FR-OR5: text and usage.
await write('responses-text', [{ request: textRequest, body: helloStream(textRequest, [DONE]) }])
await write('responses-text-no-done', [{ request: textRequest, body: helloStream(textRequest) }])
await write('responses-usage-null', [
  {
    request: textRequest,
    body: stream([
      ...streamedText(0, 'msg_1', HELLO),
      completed(textRequest, [textMessage('msg_1', HELLO)]),
    ]),
  },
])

// FR-OR6: function calls.
const CHECK = ['Let me ', 'check.']
const weatherCall = (status: string, args: string) =>
  functionItem('fc_1', 'call_1', 'get_weather', args, status)
const timeCall = (status: string, args: string) =>
  functionItem('fc_2', 'call_2', 'get_time', args, status)
/** FR-OR6's first stream: text, then two calls whose events interleave and close in reverse. */
const twoCalls: readonly Event[] = [
  ...streamedText(0, 'msg_1', CHECK),
  itemAdded(1, weatherCall('in_progress', '')),
  itemAdded(2, timeCall('in_progress', '')),
  argumentsDelta(1, 'fc_1', '{"city":'),
  argumentsDelta(2, 'fc_2', '{"tz":'),
  argumentsDelta(2, 'fc_2', '"CET"}'),
  argumentsDelta(1, 'fc_1', '"Paris"}'),
  itemDone(2, timeCall('completed', '{"tz":"CET"}')),
  itemDone(1, weatherCall('completed', '{"city":"Paris"}')),
]
const twoCallsOutput = [
  textMessage('msg_1', CHECK),
  weatherCall('completed', '{"city":"Paris"}'),
  timeCall('completed', '{"tz":"CET"}'),
]
await write('responses-tool-calls', [
  {
    request: toolsRequest,
    body: stream([...twoCalls, completed(toolsRequest, twoCallsOutput, { input: 80, output: 30 })]),
  },
])
await write('responses-tool-calls-incomplete', [
  {
    request: toolsRequest,
    body: stream([
      ...streamedText(0, 'msg_1', CHECK),
      itemAdded(1, weatherCall('in_progress', '')),
      argumentsDelta(1, 'fc_1', '{"city":"Paris"}'),
      itemDone(1, weatherCall('completed', '{"city":"Paris"}')),
      itemAdded(2, timeCall('in_progress', '')),
      argumentsDelta(2, 'fc_2', '{"tz":'),
      argumentsDelta(2, 'fc_2', '"CE'),
      incomplete(toolsRequest, 'max_output_tokens', [
        textMessage('msg_1', CHECK),
        weatherCall('completed', '{"city":"Paris"}'),
        timeCall('incomplete', '{"tz":"CE'),
      ]),
    ]),
  },
])
await write('responses-tool-calls-terminal-output', [
  {
    request: toolsRequest,
    body: stream([
      itemAdded(0, weatherCall('in_progress', '')),
      argumentsDelta(0, 'fc_1', '{"city":"Paris"}'),
      itemDone(0, weatherCall('completed', '{"city":"Paris"}')),
      completed(
        toolsRequest,
        [weatherCall('completed', '{"city":"Paris"}'), timeCall('completed', '{"tz":"CET"}')],
        { input: 80, output: 20 },
      ),
    ]),
  },
])

// FR-OR7: other endings.
const SHORT = ['Hello', ', wor']
const partial = streamedText(0, 'msg_1', SHORT).slice(0, -1)
const partialOutput = [message('msg_1', 'incomplete', [outputText(SHORT.join(''))])]
await write('responses-content-filter', [
  {
    request: textRequest,
    body: stream([...partial, incomplete(textRequest, 'content_filter', partialOutput)]),
  },
])
await write('responses-other-reason', [
  {
    request: textRequest,
    body: stream([...partial, incomplete(textRequest, 'other_reason', partialOutput)]),
  },
])
await write('responses-eof', [{ request: textRequest, body: stream(partial) }])
await write('responses-done-no-terminal', [
  { request: textRequest, body: stream([...partial, DONE]) },
])

// FR-OR8: failures.
await write('responses-error-event', [
  {
    request: textRequest,
    body: stream([
      created(textRequest),
      ...partial,
      errorEvent('model_overloaded', 'The model is overloaded.'),
      failed(textRequest, 'server_error', 'The response failed.'),
    ]),
  },
])
await write('responses-error-null-code', [
  {
    request: textRequest,
    body: stream([
      created(textRequest),
      errorEvent(null, 'Something went wrong.'),
      failed(textRequest, 'server_error', 'The response failed.'),
    ]),
  },
])
await write('responses-failed', [
  {
    request: textRequest,
    body: stream([created(textRequest), failed(textRequest, 'model_error', 'The model failed.')]),
  },
])
await write('responses-invalid-json', [
  {
    request: textRequest,
    body: `${stream([created(textRequest)])}event: response.output_text.delta\ndata: {"type": "response.output_text.delta", "delta": \n\n`,
  },
])
const tooMany = {
  error: { message: 'Too many requests.', type: 'too_many_requests', param: null, code: null },
}
await write('responses-retry-429', [
  {
    request: textRequest,
    status: 429,
    headers: { ...JSON_TYPE, 'retry-after': '2' },
    body: JSON.stringify(tooMany),
  },
  { request: textRequest, body: helloStream(textRequest) },
])
const boundedText = body([system('You are terse.'), user('Say hello.')], { max_output_tokens: 8 })
await write('responses-error-400', [
  {
    request: boundedText,
    status: 400,
    headers: JSON_TYPE,
    body: JSON.stringify({
      error: {
        message: 'max_output_tokens must be at least 16.',
        type: 'invalid_request',
        param: 'max_output_tokens',
        code: 'invalid_value',
      },
    }),
  },
])

// FR-OR9: every event the model ignores, interleaved with FR-OR6's first stream.
const REFUSAL = 'I will not say that.'
const REASONING = 'The user wants weather and time.'
const SUMMARY = 'Two lookups.'
const reasoningItem = (content: readonly Json[], summary: readonly Json[]): JsonObject => ({
  type: 'reasoning',
  id: 'rs_1',
  content,
  summary,
})
const at = (index: number, extra: JsonObject) => ({
  item_id: 'msg_1',
  output_index: index,
  ...extra,
})
const textPart = { type: 'output_text', text: '', annotations: [] }
const refusalPart = { type: 'refusal', refusal: '' }
const calls = twoCalls.slice(4)
const reasoningAt = (extra: JsonObject) => ({ item_id: 'rs_1', output_index: 3, ...extra })
const citation = {
  type: 'url_citation',
  url: 'https://example.invalid/',
  start_index: 0,
  end_index: 3,
  title: 'A',
}
const noisy: readonly (Event | string)[] = [
  created(toolsRequest),
  inProgress(toolsRequest),
  { type: 'acme:trace', note: 'a slug-prefixed event' },
  ...twoCalls.slice(0, 1),
  { type: 'response.content_part.added', ...at(0, { content_index: 0, part: textPart }) },
  ...twoCalls.slice(1, 3),
  {
    type: 'response.output_text.done',
    ...at(0, { content_index: 0, text: CHECK.join('') }),
  },
  {
    type: 'response.output_text.annotation.added',
    ...at(0, { content_index: 0, annotation_index: 0, annotation: citation }),
  },
  {
    type: 'response.content_part.done',
    ...at(0, { content_index: 0, part: outputText(CHECK.join('')) }),
  },
  { type: 'response.content_part.added', ...at(0, { content_index: 1, part: refusalPart }) },
  { type: 'response.refusal.delta', ...at(0, { content_index: 1, delta: REFUSAL }) },
  { type: 'response.refusal.done', ...at(0, { content_index: 1, refusal: REFUSAL }) },
  {
    type: 'response.content_part.done',
    ...at(0, { content_index: 1, part: { type: 'refusal', refusal: REFUSAL } }),
  },
  itemDone(
    0,
    message('msg_1', 'completed', [
      outputText(CHECK.join('')),
      { type: 'refusal', refusal: REFUSAL },
    ]),
  ),
  ...calls.slice(0, 6),
  {
    type: 'response.function_call_arguments.done',
    item_id: 'fc_2',
    output_index: 2,
    arguments: '{"tz":"CET"}',
  },
  {
    type: 'response.function_call_arguments.done',
    item_id: 'fc_1',
    output_index: 1,
    arguments: '{"city":"Paris"}',
  },
  ...calls.slice(6),
  itemAdded(3, reasoningItem([], [])),
  {
    type: 'response.reasoning_summary_part.added',
    ...reasoningAt({ summary_index: 0, part: { type: 'summary_text', text: '' } }),
  },
  {
    type: 'response.reasoning_summary_text.delta',
    ...reasoningAt({ summary_index: 0, delta: SUMMARY }),
  },
  {
    type: 'response.reasoning_summary_text.done',
    ...reasoningAt({ summary_index: 0, text: SUMMARY }),
  },
  {
    type: 'response.reasoning_summary_part.done',
    ...reasoningAt({ summary_index: 0, part: { type: 'summary_text', text: SUMMARY } }),
  },
  { type: 'response.reasoning.delta', ...reasoningAt({ content_index: 0, delta: REASONING }) },
  { type: 'response.reasoning.done', ...reasoningAt({ content_index: 0, text: REASONING }) },
  itemDone(
    3,
    reasoningItem(
      [{ type: 'reasoning_text', text: REASONING }],
      [{ type: 'summary_text', text: SUMMARY }],
    ),
  ),
  completed(
    toolsRequest,
    [
      message('msg_1', 'completed', [
        outputText(CHECK.join('')),
        { type: 'refusal', refusal: REFUSAL },
      ]),
      ...twoCallsOutput.slice(1),
      reasoningItem(
        [{ type: 'reasoning_text', text: REASONING }],
        [{ type: 'summary_text', text: SUMMARY }],
      ),
    ],
    { input: 80, output: 30 },
  ),
  DONE,
]
await write('responses-noisy', [{ request: toolsRequest, body: stream(noisy) }])

// FR-OR10: an agent's two model calls.
const agentTool = tool('get_weather', 'The current weather in a city.', objectOf('city'))
const agentStart = [system('You report the weather.'), user('Weather in Paris?')]
const firstStep = body(agentStart, { tools: [agentTool], tool_choice: 'auto' })
const secondStep = body(
  [
    ...agentStart,
    functionCall('call_1', 'get_weather', '{"city":"Paris"}'),
    functionOutput('call_1', '{"sky":"clear","temp":18}'),
  ],
  { tools: [agentTool], tool_choice: 'auto' },
)
const SUNNY = ['It is clear ', 'in Paris.']
await write('responses-agent', [
  {
    request: firstStep,
    body: stream([
      itemAdded(0, weatherCall('in_progress', '')),
      argumentsDelta(0, 'fc_1', '{"city":"Paris"}'),
      itemDone(0, weatherCall('completed', '{"city":"Paris"}')),
      completed(firstStep, [weatherCall('completed', '{"city":"Paris"}')], {
        input: 40,
        output: 8,
      }),
    ]),
  },
  {
    request: secondStep,
    body: stream([
      ...streamedText(0, 'msg_1', SUNNY),
      completed(secondStep, [textMessage('msg_1', SUNNY)], { input: 60, output: 6 }),
    ]),
  },
])

// FR-OR12 (ADR 0012, section 3b): a reasoning item with encrypted content, sent back without
// its id or content before the function call; one without encrypted content, not sent back.
const INCLUDE = { include: ['reasoning.encrypted_content'] }
const reasoningStart = [user('Weather in Paris?')]
const reasoningStep = (input: readonly Json[]) =>
  body(input, { tools: [agentTool], tool_choice: 'auto', ...INCLUDE })
const THOUGHT = [{ type: 'summary_text', text: 'Look it up.' }]
const thought = (encrypted: boolean, status: 'added' | 'done'): JsonObject => ({
  type: 'reasoning',
  id: 'rs_1',
  summary: status === 'done' ? THOUGHT : [],
  content: status === 'done' ? [{ type: 'reasoning_text', text: 'The user wants Paris.' }] : [],
  ...(encrypted && status === 'done' ? { encrypted_content: 'enc-abc' } : {}),
})
const parisLookup = (status: string, args: string) =>
  functionItem('fc_1', 'call_1', 'get_weather', args, status)
for (const encrypted of [true, false]) {
  const first = reasoningStep(reasoningStart)
  const second = reasoningStep([
    ...reasoningStart,
    ...(encrypted ? [{ type: 'reasoning', summary: THOUGHT, encrypted_content: 'enc-abc' }] : []),
    functionCall('call_1', 'get_weather', '{"city":"Paris"}'),
    functionOutput('call_1', '{"sky":"clear","temp":18}'),
  ])
  await write(encrypted ? 'responses-reasoning' : 'responses-reasoning-plain', [
    {
      request: first,
      body: stream([
        itemAdded(0, thought(encrypted, 'added')),
        itemDone(0, thought(encrypted, 'done')),
        itemAdded(1, parisLookup('in_progress', '')),
        argumentsDelta(1, 'fc_1', '{"city":"Paris"}'),
        itemDone(1, parisLookup('completed', '{"city":"Paris"}')),
        completed(
          first,
          [thought(encrypted, 'done'), parisLookup('completed', '{"city":"Paris"}')],
          {
            input: 40,
            output: 30,
          },
        ),
      ]),
    },
    {
      request: second,
      body: stream([
        ...streamedText(0, 'msg_1', SUNNY),
        completed(second, [textMessage('msg_1', SUNNY)], { input: 70, output: 6 }),
      ]),
    },
  ])
}

// FR-OR13 (ADR 0012, amendment of 2 Dec): a reasoning item with raw text only, as a server that
// refuses `include` returns it (Scaleway, M8 T7), sent back with its text when the model sets
// `reasoningText`. No `include` is sent.
const RAW = 'The user wants Paris; call get_weather.'
const rawThought = (status: 'added' | 'done'): JsonObject => ({
  type: 'reasoning',
  id: 'rs_1',
  summary: [],
  content: status === 'done' ? [{ type: 'reasoning_text', text: RAW }] : [],
})
const rawStep = (input: readonly Json[]) => body(input, { tools: [agentTool], tool_choice: 'auto' })
const rawFirst = rawStep(reasoningStart)
const rawSecond = rawStep([
  ...reasoningStart,
  { type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: RAW }] },
  functionCall('call_1', 'get_weather', '{"city":"Paris"}'),
  functionOutput('call_1', '{"sky":"clear","temp":18}'),
])
await write('responses-reasoning-text', [
  {
    request: rawFirst,
    body: stream([
      itemAdded(0, rawThought('added')),
      itemDone(0, rawThought('done')),
      itemAdded(1, parisLookup('in_progress', '')),
      argumentsDelta(1, 'fc_1', '{"city":"Paris"}'),
      itemDone(1, parisLookup('completed', '{"city":"Paris"}')),
      completed(rawFirst, [rawThought('done'), parisLookup('completed', '{"city":"Paris"}')], {
        input: 40,
        output: 30,
      }),
    ]),
  },
  {
    request: rawSecond,
    body: stream([
      ...streamedText(0, 'msg_1', SUNNY),
      completed(rawSecond, [textMessage('msg_1', SUNNY)], { input: 80, output: 6 }),
    ]),
  },
])

// FR-RES6 and FR-RES7: an invalid request with no code, and a 429, not retried by the test.
await write('responses-errors/invalid-request', [
  {
    request: textRequest,
    status: 400,
    headers: JSON_TYPE,
    body: JSON.stringify({
      error: {
        message: 'The input is too long.',
        type: 'invalid_request',
        param: null,
        code: null,
      },
    }),
  },
])
await write('responses-errors/too-many-requests', [
  { request: textRequest, status: 429, headers: JSON_TYPE, body: JSON.stringify(tooMany) },
])
