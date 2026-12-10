// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/requests.json` (ADR 0026 §4; FR-PMD8): what `httpProvider` sends for media in the three
// wire formats, through a recording `fetch` that answers with the replies of `replies` (the
// package's hand-written cassettes, by format: `text` and `toolCall`). `provider` and `formats`
// give the provider's options and each format's model (`messages` with its `maxTokens`).
//
// Each entry of `calls` is one model call of `request` (the core's request without its signal):
// `sent` lists each request the fetch saw, its `url` and its `body` as JSON; a refused call sent
// nothing and yields one `error` part, `refusal`, with `requestSent` false and the error's
// `name`, `code`, `status`, `retryable` and `message`. The calls are FR-MED5's user messages, a
// PDF by URL and a tool exchange whose first result is tool content, in each format.
//
// Each entry of `runs` is a run (`support.ts`, without its model) whose tool answers the call id
// of its format's `toolCall` reply, so it returns tool content, over a provider whose fetch
// answers with `replies` in order: `middleware` is empty, or `tool-content-as-value`, the README's
// remedy, a `prepareModel` hook that turns each tool content result into a `value` result without
// its parts. `sent` and `events` are what the fetch saw and what the run emitted.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AgentEvent,
  ContentPart,
  Message,
  Middleware,
  ModelPort,
  ModelRequest,
  ModelStreamPart,
  PreparedRequest,
} from '@lugos/core'
import { type HttpProvider, httpProvider, ProviderError } from '@lugos/provider-http'
import { canonicalize } from '../canonical.ts'
import { agentOf, type MediaRun, PDF, PNG, text } from './support.ts'

const SOURCE = 'packages/provider-http/test/acceptance/media.test.ts'
const CASSETTES = 'typescript/packages/provider-http/test/cassettes'

const IMAGE_URL = 'https://example.test/chart.png?sig=x'
const PDF_URL = 'https://example.test/report.pdf?sig=y'
const PROVIDER = { baseURL: 'https://api.example.invalid/v1', maxRetries: 0 } as const
const FORMATS = {
  chat: { model: 'm' },
  responses: { model: 'm' },
  messages: { model: 'm', maxTokens: 64 },
} as const
type Format = keyof typeof FORMATS
const REPLIES: Readonly<Record<Format, { readonly text: string; readonly toolCall: string }>> = {
  chat: {
    text: 'contract/text-reply/001-post-v1-chat-completions.json',
    toolCall: 'contract/tool-call-reply/001-post-v1-chat-completions.json',
  },
  responses: {
    text: 'responses-contract/text-reply/001-post-v1-responses.json',
    toolCall: 'responses-contract/tool-call-reply/001-post-v1-responses.json',
  },
  messages: {
    text: 'messages-contract/text-reply/001-post-v1-messages.json',
    toolCall: 'messages-contract/tool-call-reply/001-post-v1-messages.json',
  },
}

const pngByURL: ContentPart = { type: 'image', mediaType: 'image/png', url: IMAGE_URL }
const pdfByURL: ContentPart = { type: 'file', mediaType: 'application/pdf', url: PDF_URL }
const user = (...content: ContentPart[]): Message[] => [{ role: 'user', content }]

/** The tool exchange of the reference's test: the first result is tool content. */
const TOOL_EXCHANGE: readonly Message[] = [
  ...user(text('Plot the sales.')),
  {
    role: 'assistant',
    content: [
      { type: 'tool-call', callId: 'call_1', name: 'plot', input: '{}' },
      { type: 'tool-call', callId: 'call_2', name: 'count', input: '{}' },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        callId: 'call_1',
        name: 'plot',
        kind: 'content',
        output: { months: 12 },
        content: [text('Chart:'), PNG, PDF],
      },
      { type: 'tool-result', callId: 'call_2', name: 'count', kind: 'value', output: 3 },
    ],
  },
]

const CALLS: readonly { readonly name: string; readonly messages: readonly Message[] }[] = [
  { name: 'one text part', messages: user(text('Describe the chart.')) },
  { name: 'text and an inline PNG', messages: user(text('Describe the chart.'), PNG) },
  { name: 'a PNG by URL', messages: user(pngByURL) },
  {
    name: 'text and an inline PDF with its filename',
    messages: user(text('Summarise the report.'), PDF),
  },
  { name: 'a PDF by URL', messages: user(pdfByURL) },
  {
    name: 'text, a PNG and a PDF by URL',
    messages: user(text('Describe both.'), pngByURL, pdfByURL),
  },
  { name: 'tool content with an image and a PDF', messages: TOOL_EXCHANGE },
]

type Sent = { readonly url: string; readonly body: unknown }

/** A model of `format` whose fetch records each request and answers with `replies` in order. */
function recording(format: Format, replies: readonly string[]) {
  const sent: Sent[] = []
  const provider: HttpProvider = httpProvider({
    ...PROVIDER,
    apiKey: () => 'test-key',
    fetch: async (input, init) => {
      const request = new Request(input, init)
      sent.push({ url: request.url, body: JSON.parse(await request.text()) })
      const body = replies[sent.length - 1]
      if (body === undefined) throw new Error(`no reply for request ${sent.length}`)
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const model: ModelPort =
    format === 'chat'
      ? provider.chat(FORMATS.chat.model)
      : format === 'responses'
        ? provider.responses(FORMATS.responses.model)
        : provider.messages(FORMATS.messages.model, { maxTokens: FORMATS.messages.maxTokens })
  return { model, sent }
}

/** The README's remedy: each tool content result sent as a `value` result, without its parts. */
const outputOnly: Middleware = {
  prepareModel: (_ctx, request): PreparedRequest => ({
    tools: request.tools,
    messages: request.messages.map((message) =>
      message.role !== 'tool'
        ? message
        : {
            role: 'tool',
            content: message.content.map(({ content: _parts, ...result }) =>
              result.kind === 'content' ? { ...result, kind: 'value' } : result,
            ),
          },
    ),
  }),
}

/** The call id of each format's `toolCall` reply, so that the run's tool answers that call. */
const CALL_IDS: Readonly<Record<Format, string>> = {
  chat: 'call-1',
  responses: 'call_1',
  messages: 'toolu_1',
}

/** FR-MED6's run in `format`: a forecaster whose tool returns tool content with an image. */
const runOf = (format: Format): Omit<MediaRun, 'model'> => ({
  agent: {
    name: 'forecaster',
    budget: { maxSteps: 2 },
    tools: [
      {
        name: 'get_weather',
        description: 'Returns the current weather in a city.',
        inputSchema: { type: 'object' },
        effect: 'read',
        calls: { [CALL_IDS[format]]: { content: [text('Radar:'), PNG], output: { sky: 'clear' } } },
      },
    ],
    clock: { start: 0, step: 1 },
  },
  ids: { prefix: 'run-' },
  input: 'What is the weather in Paris?',
})

/** The fixture file, reading the replies under `repository`. */
export async function requestsFile(repository: string, pin: string) {
  const replies = Object.fromEntries(
    await Promise.all(
      Object.entries(REPLIES).map(async ([format, paths]) => {
        const body = async (path: string): Promise<string> =>
          JSON.parse(await readFile(join(repository, CASSETTES, path), 'utf8')).response.body
        return [format, { text: await body(paths.text), toolCall: await body(paths.toolCall) }]
      }),
    ),
  )
  const calls = []
  for (const format of ['chat', 'responses', 'messages'] as const) {
    for (const { name, messages } of CALLS) {
      const { model, sent } = recording(format, [replies[format].text])
      const request: Omit<ModelRequest, 'signal'> = {
        messages,
        tools: [],
        toolChoice: 'auto',
        responseFormat: { type: 'text' },
      }
      const parts: ModelStreamPart[] = []
      for await (const part of model.stream({ ...request, signal: new AbortController().signal })) {
        parts.push(part)
      }
      const [first] = parts
      const error = first?.type === 'error' ? first.error : undefined
      const refused = sent.length === 0
      if (
        refused &&
        (!(error instanceof ProviderError) ||
          first?.type !== 'error' ||
          first.requestSent !== false ||
          parts.length !== 1)
      ) {
        throw new Error(`requests ${format} ${name}: nothing sent, yet no refusal`)
      }
      const refusal =
        error instanceof ProviderError && refused
          ? {
              type: 'error',
              requestSent: false,
              error: {
                name: error.name,
                code: error.code,
                status: error.status,
                retryable: error.retryable,
                message: error.message,
              },
            }
          : undefined
      calls.push({ format, name, request, sent, ...(refusal && { refusal }) })
    }
  }
  const runs = []
  for (const [format, middleware] of [
    ['chat', []],
    ['chat', ['tool-content-as-value']],
    ['responses', []],
    ['messages', []],
  ] as const) {
    const order = ['toolCall', 'text'] as const
    const { model, sent } = recording(
      format,
      order.map((name) => replies[format][name]),
    )
    const run = runOf(format)
    const setup: MediaRun = { ...run, model: { id: model.id, turns: [] } }
    const events: AgentEvent[] = []
    const hooks = middleware.length === 0 ? [] : [outputOnly]
    for await (const event of agentOf(setup, hooks, model).run(setup.input)) events.push(event)
    runs.push({
      format,
      name: middleware.length === 0 ? 'a tool returning tool content' : 'the same, remedied',
      middleware,
      run,
      replies: order,
      sent,
      events: JSON.parse(canonicalize(events)),
    })
  }
  return {
    fixture: 'media-requests',
    version: 1,
    pin,
    source: SOURCE,
    provider: PROVIDER,
    formats: FORMATS,
    replies,
    calls,
    runs,
  }
}
