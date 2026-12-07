// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Writes the hand-written Messages API cassettes, offline:
// `bun packages/provider-http/test/support/write-messages-cassettes.ts`.
// Requests and event streams are written here by hand in the Messages API wire format, version
// 2026-10-21 (ADR 0012, section 3), with short ids; the model under test never writes them.
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
type JsonObject = { readonly [key: string]: Json }

const root = fileURLToPath(new URL('../cassettes', import.meta.url))
const url = 'https://api.example.invalid/v1/messages'

// Requests.

const system = (text: string): Json[] => [{ type: 'text', text }]
const user = (text: string): JsonObject => ({ role: 'user', content: [{ type: 'text', text }] })
const objectOf = (key: string, extra: JsonObject = {}): JsonObject => ({
  type: 'object',
  properties: { [key]: { type: 'string' } },
  required: [key],
  ...extra,
})
const tool = (name: string, description: string, schema: JsonObject): JsonObject => ({
  name,
  description,
  input_schema: schema,
})
const body = (messages: readonly Json[], options: JsonObject = {}): JsonObject => ({
  model: 'm',
  messages,
  max_tokens: 512,
  ...options,
  stream: true,
})

// Events.

type Event = JsonObject & { readonly type: string }
type Usage = {
  readonly input: number
  readonly creation?: number | null
  readonly read?: number | null
}

const messageStart = ({ input, creation = 0, read = 0 }: Usage): Event => ({
  type: 'message_start',
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    content: [],
    model: 'm',
    stop_reason: null,
    stop_sequence: null,
    usage: {
      input_tokens: input,
      cache_creation_input_tokens: creation,
      cache_read_input_tokens: read,
      output_tokens: 1,
    },
  },
})
const blockStart = (index: number, block: JsonObject): Event => ({
  type: 'content_block_start',
  index,
  content_block: block,
})
const delta = (index: number, value: JsonObject): Event => ({
  type: 'content_block_delta',
  index,
  delta: value,
})
const blockStop = (index: number): Event => ({ type: 'content_block_stop', index })
const messageDelta = (stopReason: string, output: number): Event => ({
  type: 'message_delta',
  delta: { stop_reason: stopReason, stop_sequence: null },
  usage: { output_tokens: output },
})
const messageStop: Event = { type: 'message_stop' }
const ping: Event = { type: 'ping' }

const textBlock = (index: number, pieces: readonly string[]): Event[] => [
  blockStart(index, { type: 'text', text: '' }),
  ...pieces.map((text) => delta(index, { type: 'text_delta', text })),
  blockStop(index),
]
const thinkingBlock = (index: number, thinking: string, signature: string): Event[] => [
  blockStart(index, { type: 'thinking', thinking: '', signature: '' }),
  delta(index, { type: 'thinking_delta', thinking }),
  delta(index, { type: 'signature_delta', signature }),
  blockStop(index),
]
const toolBlock = (index: number, id: string, name: string, pieces: readonly string[]): Event[] => [
  blockStart(index, { type: 'tool_use', id, name, input: {} }),
  ...pieces.map((partial_json) => delta(index, { type: 'input_json_delta', partial_json })),
  blockStop(index),
]

/** The event-stream body: each event with its `event` field. */
const stream = (events: readonly Event[]): string =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

/** A text reply ending with `stopReason`. */
const textReply = (stopReason: string, usage: Usage = { input: 12 }, output = 4): string =>
  stream([
    messageStart(usage),
    ...textBlock(0, ['Hello', ', world.']),
    messageDelta(stopReason, output),
    messageStop,
  ])

// Cassettes.

type Exchange = {
  readonly request: JsonObject
  readonly body: string
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
}

async function write(name: string, exchanges: readonly Exchange[]) {
  const directory = join(root, name)
  await rm(directory, { recursive: true, force: true })
  await mkdir(directory, { recursive: true })
  for (const [index, exchange] of exchanges.entries()) {
    const cassette = {
      request: { method: 'POST', url, headers: {}, body: JSON.stringify(exchange.request) },
      response: {
        status: exchange.status ?? 200,
        headers: exchange.headers ?? { 'content-type': 'text/event-stream; charset=utf-8' },
        body: exchange.body,
      },
    }
    const file = `${String(index + 1).padStart(3, '0')}-post-v1-messages.json`
    await writeFile(join(directory, file), `${JSON.stringify(cassette, null, 2)}\n`)
  }
}

// FR-MSG1: the two scenarios of modelPortContract; the tool call comes after a thinking block.
const terse = system('You are a terse assistant.')
const pong = body([user('Reply with the single word: pong')], { system: terse, max_tokens: 16 })
const weatherTool = tool(
  'get_weather',
  'Returns the current weather in a city.',
  objectOf('city', { additionalProperties: false }),
)
const paris = body([user('What is the weather in Paris?')], {
  system: terse,
  tools: [weatherTool],
  tool_choice: { type: 'tool', name: 'get_weather' },
  max_tokens: 64,
})
await write('messages-contract/text-reply', [
  {
    request: pong,
    body: stream([
      messageStart({ input: 20 }),
      ...textBlock(0, ['pong']),
      messageDelta('end_turn', 1),
      messageStop,
    ]),
  },
])
await write('messages-contract/tool-call-reply', [
  {
    request: paris,
    body: stream([
      messageStart({ input: 60 }),
      ...thinkingBlock(0, 'The user wants Paris.', 'sig-0'),
      ...toolBlock(1, 'toolu_1', 'get_weather', ['{"city": ', '"Paris"}']),
      messageDelta('tool_use', 9),
      messageStop,
    ]),
  },
])

// FR-MSG4: thinking, text, redacted thinking, a tool call in three deltas, thinking and a tool
// call with no delta; the second step sends the blocks back in that order.
const reporter = system('You report the weather.')
const lookups = [
  tool('get_weather', 'The current weather in a city.', objectOf('city')),
  tool('get_time', 'The current time in a time zone.', objectOf('tz')),
]
const question = user('Weather and time in Paris?')
const stepOptions = { system: reporter, tools: lookups, tool_choice: { type: 'auto' } }
const firstStep = body([question], stepOptions)
const secondStep = body(
  [
    question,
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Weather first.', signature: 'sig-1' },
        { type: 'text', text: 'Checking.' },
        { type: 'redacted_thinking', data: 'redacted-1' },
        { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Paris' } },
        { type: 'thinking', thinking: 'Then the time.', signature: 'sig-2' },
        { type: 'tool_use', id: 'toolu_2', name: 'get_time', input: {} },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"sky":"clear"}' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: '{"time":"12:00"}' },
      ],
    },
  ],
  stepOptions,
)
await write('messages-blocks', [
  {
    request: firstStep,
    body: stream([
      messageStart({ input: 80 }),
      ...thinkingBlock(0, 'Weather first.', 'sig-1'),
      ...textBlock(1, ['Check', 'ing.']),
      blockStart(2, { type: 'redacted_thinking', data: 'redacted-1' }),
      blockStop(2),
      ...toolBlock(3, 'toolu_1', 'get_weather', ['{"city"', ': "Par', 'is"}']),
      ...thinkingBlock(4, 'Then the time.', 'sig-2'),
      ...toolBlock(5, 'toolu_2', 'get_time', []),
      messageDelta('tool_use', 40),
      messageStop,
    ]),
  },
  {
    request: secondStep,
    body: stream([
      messageStart({ input: 140 }),
      ...textBlock(0, ['Clear, ', '12:00.']),
      messageDelta('end_turn', 6),
      messageStop,
    ]),
  },
])

// FR-MSG5: each stop reason, and a stream cut before message_stop.
const hello = body([user('Say hello.')])
for (const reason of [
  'end_turn',
  'stop_sequence',
  'tool_use',
  'max_tokens',
  'model_context_window_exceeded',
  'refusal',
  'pause_turn',
]) {
  await write(`messages-stop/${reason}`, [{ request: hello, body: textReply(reason) }])
}
await write('messages-stop/cut', [
  { request: hello, body: stream([messageStart({ input: 12 }), ...textBlock(0, ['Hel'])]) },
])

// FR-MSG6: usage with cache counts, and with null ones.
await write('messages-usage/cached', [
  {
    request: hello,
    body: stream([
      messageStart({ input: 10, creation: 20, read: 30 }),
      ...textBlock(0, ['Hello.']),
      { ...messageDelta('end_turn', 5) },
      { ...messageDelta('end_turn', 12) },
      messageStop,
    ]),
  },
])
await write('messages-usage/null', [
  { request: hello, body: textReply('end_turn', { input: 10, creation: null, read: null }, 12) },
])

// FR-RES5: the last message_delta reports the thinking tokens, in the shape of the recorded
// session live-m8/messages/cache/002.
await write('messages-usage/thinking', [
  {
    request: hello,
    body: stream([
      messageStart({ input: 4 }),
      ...textBlock(0, ['Hello.']),
      {
        ...messageDelta('end_turn', 19),
        usage: { output_tokens: 19, output_tokens_details: { thinking_tokens: 7 } },
      },
      messageStop,
    ]),
  },
])

// FR-MSG7: events the model ignores, then an error event.
await write('messages-noisy', [
  {
    request: hello,
    body: stream([
      messageStart({ input: 12 }),
      ping,
      blockStart(0, { type: 'text', text: '' }),
      delta(0, { type: 'text_delta', text: 'Hello' }),
      delta(0, {
        type: 'citations_delta',
        citation: {
          type: 'char_location',
          cited_text: 'Hello',
          document_index: 0,
          start_char_index: 0,
          end_char_index: 5,
        },
      }),
      { type: 'acme_event', note: 'an event this version does not name' },
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ]),
  },
])

// FR-RES6 to FR-RES9: failures the provider codes. Error bodies follow the Messages API
// envelope `{ type: 'error', error: { type, message } }`.
const failure = (status: number, type: string, message: string, extra: JsonObject = {}) => ({
  request: hello,
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ type: 'error', error: { type, message, ...extra } }),
})
await write('messages-errors/context-overflow', [
  failure(400, 'invalid_request_error', 'prompt is too long: 210000 tokens > 200000 maximum'),
])
await write('messages-errors/rate-limited', [
  failure(429, 'rate_limit_error', 'Number of request tokens has exceeded your rate limit.'),
])
await write('messages-errors/spend-limit', [
  failure(429, 'rate_limit_error', 'Your workspace has reached its spend limit.', {
    details: { error_code: 'enforced_spend_limit_reached' },
  }),
])
await write('messages-errors/overloaded-then-reply', [
  failure(529, 'overloaded_error', 'Overloaded'),
  { request: hello, body: textReply('end_turn') },
])
await write('messages-errors/overloaded-in-stream', [
  {
    request: hello,
    body: stream([
      messageStart({ input: 12 }),
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ]),
  },
])
