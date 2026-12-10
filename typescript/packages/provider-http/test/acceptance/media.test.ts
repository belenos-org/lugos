// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED5 to FR-MED8 and FR-MED17 (M20 T3, ADR 0025 §1 to §4): image and file parts in the three
// wire formats, over a recording fetch. The expected bodies are hand-built from each format's
// documentation (read on 10 Dec) and, for Open Responses, checked against the vendored excerpt.
// Each base64 payload is recorded as its byte size and SHA-256, never as its bytes: the test
// replaces each payload it sends by that record before comparing.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type {
  AgentEvent,
  ContentPart,
  FilePart,
  ImagePart,
  Message,
  Middleware,
  ModelPort,
  ModelRequest,
  ModelStreamPart,
  PreparedRequest,
  RunInput,
  Tool,
} from '@lugos/core'
import { defineAgent, toolContent } from '@lugos/core'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { type HttpProvider, httpProvider, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'

/** A real 1×1 PNG and a one-page PDF, base64-encoded. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PDF =
  'JVBERi0xLjAKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqIDIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iaiAzIDAgb2JqPDwvVHlwZS9QYWdlL01lZGlhQm94WzAgMCAzIDNdL1BhcmVudCAyIDAgUj4+ZW5kb2JqCnRyYWlsZXI8PC9Sb290IDEgMCBSPj4KJSVFT0YK'
/** The two payloads as the fixtures record them: byte size and SHA-256 of the decoded bytes. */
const PNG_RECORD =
  '<70 bytes, sha256 497790947d4666760ce38f3c00e852c71fdb66cae849bae8e9ede352719e1581>'
const PDF_RECORD =
  '<189 bytes, sha256 cd9286fff7c20f29cccbe2d9b6474ca9b4f2ebbf5214345aabefd07aff4a9ba1>'

/** A payload's record, computed from its bytes. */
function record(data: string): string {
  const bytes = Buffer.from(data, 'base64')
  return `<${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex')}>`
}

const IMAGE_URL = 'https://example.test/chart.png?sig=x'
const PDF_URL = 'https://example.test/report.pdf?sig=y'

const text = (value: string): ContentPart => ({ type: 'text', text: value })
const png: ImagePart = { type: 'image', mediaType: 'image/png', data: PNG }
const pngByURL: ImagePart = { type: 'image', mediaType: 'image/png', url: IMAGE_URL }
const pdf: FilePart = {
  type: 'file',
  mediaType: 'application/pdf',
  filename: 'report.pdf',
  data: PDF,
}
const pdfByURL: FilePart = { type: 'file', mediaType: 'application/pdf', url: PDF_URL }

/** FR-MED5's user messages: one text part; text and inline PNG; PNG by URL; inline PDF. */
const INPUTS: readonly (readonly ContentPart[])[] = [
  [text('Describe the chart.')],
  [text('Describe the chart.'), png],
  [pngByURL],
  [text('Summarise the report.'), pdf],
]

/** A tool exchange whose first result is tool content with an image and a PDF. */
const TOOL_EXCHANGE: readonly Message[] = [
  { role: 'user', content: [text('Plot the sales.')] },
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
        content: [text('Chart:'), png, pdf],
      },
      { type: 'tool-result', callId: 'call_2', name: 'count', kind: 'value', output: 3 },
    ],
  },
]

const requestOf = (messages: readonly Message[]): ModelRequest => ({
  messages,
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})

/** The response body of a hand-written cassette of this package. */
const reply = (path: string): string =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../cassettes/${path}`, import.meta.url)), 'utf8'))
    .response.body

const FORMATS = {
  chat: {
    model: (provider: HttpProvider) => provider.chat('m'),
    text: reply('contract/text-reply/001-post-v1-chat-completions.json'),
    toolCall: reply('contract/tool-call-reply/001-post-v1-chat-completions.json'),
  },
  responses: {
    model: (provider: HttpProvider) => provider.responses('m'),
    text: reply('responses-contract/text-reply/001-post-v1-responses.json'),
    toolCall: reply('responses-contract/tool-call-reply/001-post-v1-responses.json'),
  },
  messages: {
    model: (provider: HttpProvider) => provider.messages('m', { maxTokens: 64 }),
    text: reply('messages-contract/text-reply/001-post-v1-messages.json'),
    toolCall: reply('messages-contract/tool-call-reply/001-post-v1-messages.json'),
  },
} as const
type Format = keyof typeof FORMATS

type Sent = { readonly url: string; readonly text: string; readonly body: Record<string, unknown> }

/**
 * A provider of `format` whose fetch answers request n with stream n of `replies` and records
 * each request: its URL, its body as sent, and its body with each payload replaced by its record.
 */
function recording(format: Format, replies: readonly string[]) {
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const sentText = await request.text()
    const recorded = sentText.replaceAll(PNG, record(PNG)).replaceAll(PDF, record(PDF))
    sent.push({ url: request.url, text: sentText, body: JSON.parse(recorded) })
    const body = replies[sent.length - 1]
    if (body === undefined) throw new Error(`no reply for request ${sent.length}`)
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  const provider = httpProvider({ baseURL, apiKey: () => 'test-key', fetch, maxRetries: 0 })
  return { model: FORMATS[format].model(provider), sent }
}

async function partsOf(model: ModelPort, request: ModelRequest): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(request)) parts.push(part)
  return parts
}

/** Sends each message list through one model call of `format`; the bodies sent, recorded. */
async function bodies(format: Format, messages: readonly (readonly Message[])[]) {
  const { model, sent } = recording(
    format,
    messages.map(() => FORMATS[format].text),
  )
  for (const one of messages) await partsOf(model, requestOf(one))
  return sent.map(({ body }) => body)
}

const userMessages = INPUTS.map((content): readonly Message[] => [{ role: 'user', content }])

describe('httpProvider with media parts', () => {
  it('FR-MED5: given user messages with one text part, text and an inline PNG, a PNG by URL and an inline PDF with its filename, when httpProvider({fetch}).chat(…) sends them over a recording fetch, then the bodies equal the hand-built fixtures (image_url.url a data URL or the URL, file.file_data a data URL with filename), one text part stays a string, and each payload is recorded as its byte size and SHA-256', async () => {
    expect([record(PNG), record(PDF)]).toEqual([PNG_RECORD, PDF_RECORD])
    const sent = await bodies('chat', userMessages)

    expect(sent.map((body) => body.messages)).toEqual([
      [{ role: 'user', content: 'Describe the chart.' }],
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe the chart.' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_RECORD}` } },
          ],
        },
      ],
      [{ role: 'user', content: [{ type: 'image_url', image_url: { url: IMAGE_URL } }] }],
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Summarise the report.' },
            {
              type: 'file',
              file: {
                filename: 'report.pdf',
                file_data: `data:application/pdf;base64,${PDF_RECORD}`,
              },
            },
          ],
        },
      ],
    ])
  })

  it('FR-MED6: given Chat Completions with a tool returning tool content, and a PDF by URL, and the same runs on Responses and Messages, when the runs go, then on Chat the tool ran once, the next model call yields an error part ProviderError mapping_unsupported of status 0, not retryable, requestSent false, with no request seen for it, and the run ends run.error with that code and no usage charged for it; with a prepareModel middleware replacing tool content by its output Chat sends; the other two formats send', async () => {
    // The model calls alone: each refused before any request.
    for (const messages of [TOOL_EXCHANGE, [{ role: 'user', content: [pdfByURL] }] as const]) {
      const { model, sent } = recording('chat', [])
      const parts = await partsOf(model, requestOf(messages))
      expect(sent).toEqual([])
      expect(parts).toHaveLength(1)
      const [part] = parts
      expect(part).toMatchObject({ type: 'error', requestSent: false })
      const error = part?.type === 'error' ? part.error : undefined
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'mapping_unsupported', status: 0, retryable: false })
    }

    // A run whose tool returns tool content.
    const run = async (format: Format, middleware: readonly Middleware[] = []) => {
      let executed = 0
      const weather: Tool = {
        name: 'get_weather',
        description: 'Returns the current weather in a city.',
        inputSchema: { type: 'object' },
        effect: 'read',
        execute: () => {
          executed++
          return toolContent([text('Radar:'), png], { sky: 'clear' })
        },
      }
      const { model, sent } = recording(format, [FORMATS[format].toolCall, FORMATS[format].text])
      const agent = defineAgent({
        name: 'forecaster',
        model,
        tools: [weather],
        middleware,
        budget: { maxSteps: 2 },
      })
      const events: AgentEvent[] = []
      for await (const event of agent.run('What is the weather in Paris?')) events.push(event)
      return { executed, sent, events, usages: events.filter((event) => event.type === 'usage') }
    }

    const chat = await run('chat')
    expect(chat.executed).toBe(1)
    expect(chat.sent).toHaveLength(1)
    expect(chat.usages).toHaveLength(1)
    expect(chat.events.at(-1)).toMatchObject({
      type: 'run.error',
      error: { code: 'mapping_unsupported' },
    })

    // The README's remedy: a middleware that sends each tool content's output alone.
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
    const remedied = await run('chat', [outputOnly])
    expect(remedied.sent).toHaveLength(2)
    expect(remedied.sent[1]?.body.messages).toContainEqual({
      role: 'tool',
      tool_call_id: 'call-1',
      content: '{"sky":"clear"}',
    })
    expect(remedied.events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })

    for (const format of ['responses', 'messages'] as const) {
      const sent = await run(format)
      expect(sent.sent, format).toHaveLength(2)
      expect(sent.events.at(-1), format).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    }
  })

  it('FR-MED7: given the FR-MED5 inputs and tool content with an image and a PDF, when httpProvider(…).responses(…) sends them, then the parts are input_text, input_image.image_url and input_file (file_data a data URL, file_url, filename), tool content gives an output array whose text comes first, a value result stays a string, and every body validates against the vendored CreateResponseBody', async () => {
    const sent = await bodies('responses', [
      ...userMessages,
      [{ role: 'user', content: [pdfByURL] }],
      TOOL_EXCHANGE,
    ])

    const user = (...content: unknown[]) => [{ type: 'message', role: 'user', content }]
    expect(sent.map((body) => body.input)).toEqual([
      user({ type: 'input_text', text: 'Describe the chart.' }),
      user(
        { type: 'input_text', text: 'Describe the chart.' },
        { type: 'input_image', image_url: `data:image/png;base64,${PNG_RECORD}` },
      ),
      user({ type: 'input_image', image_url: IMAGE_URL }),
      user(
        { type: 'input_text', text: 'Summarise the report.' },
        {
          type: 'input_file',
          filename: 'report.pdf',
          file_data: `data:application/pdf;base64,${PDF_RECORD}`,
        },
      ),
      user({ type: 'input_file', file_url: PDF_URL }),
      [
        ...user({ type: 'input_text', text: 'Plot the sales.' }),
        { type: 'function_call', call_id: 'call_1', name: 'plot', arguments: '{}' },
        { type: 'function_call', call_id: 'call_2', name: 'count', arguments: '{}' },
        {
          type: 'function_call_output',
          call_id: 'call_1',
          output: [
            { type: 'input_text', text: '{"months":12}' },
            { type: 'input_text', text: 'Chart:' },
            { type: 'input_image', image_url: `data:image/png;base64,${PNG_RECORD}` },
            {
              type: 'input_file',
              filename: 'report.pdf',
              file_data: `data:application/pdf;base64,${PDF_RECORD}`,
            },
          ],
        },
        { type: 'function_call_output', call_id: 'call_2', output: '3' },
      ],
    ])

    const excerpt = await createResponseBody()
    for (const body of sent) expect(excerpt.validate(body)).toEqual([])
    // The check catches a part outside the schema.
    expect(
      excerpt.validate({ ...sent[0], input: [{ type: 'input_image', image_url: 1 }] }),
    ).not.toEqual([])
  })

  it('FR-MED8: given the FR-MED7 inputs, when httpProvider(…).messages(…) sends them, then images and PDFs are image and document blocks with a base64 source and a separate media_type, or a url source, title from filename, and tool_result.content is a text block then one block per part', async () => {
    const sent = await bodies('messages', [
      ...userMessages,
      [{ role: 'user', content: [pdfByURL] }],
      TOOL_EXCHANGE,
    ])

    const user = (...content: unknown[]) => [{ role: 'user', content }]
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG_RECORD },
    }
    const document = {
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: PDF_RECORD },
      title: 'report.pdf',
    }
    expect(sent.map((body) => body.messages)).toEqual([
      user({ type: 'text', text: 'Describe the chart.' }),
      user({ type: 'text', text: 'Describe the chart.' }, image),
      user({ type: 'image', source: { type: 'url', url: IMAGE_URL } }),
      user({ type: 'text', text: 'Summarise the report.' }, document),
      user({ type: 'document', source: { type: 'url', url: PDF_URL } }),
      [
        ...user({ type: 'text', text: 'Plot the sales.' }),
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'call_1', name: 'plot', input: {} },
            { type: 'tool_use', id: 'call_2', name: 'count', input: {} },
          ],
        },
        ...user(
          {
            type: 'tool_result',
            tool_use_id: 'call_1',
            content: [
              { type: 'text', text: '{"months":12}' },
              { type: 'text', text: 'Chart:' },
              image,
              document,
            ],
          },
          { type: 'tool_result', tool_use_id: 'call_2', content: '3' },
        ),
      ],
    ])
  })

  it('FR-MED17: given runs with URL parts through the three formats, under denyNetwork(), when the model calls are made, then the only request is the recording fetch’s, the URL appears verbatim in its body and nothing else is fetched', async () => {
    const inputs: Record<Format, RunInput> = {
      chat: [text('Describe the chart.'), pngByURL],
      responses: [text('Describe both.'), pngByURL, pdfByURL],
      messages: [text('Describe both.'), pngByURL, pdfByURL],
    }
    const denial = denyNetwork()
    try {
      for (const format of ['chat', 'responses', 'messages'] as const) {
        const { model, sent } = recording(format, [FORMATS[format].text])
        const agent = defineAgent({ name: 'reader', model, budget: { maxSteps: 1 } })
        const events: AgentEvent[] = []
        for await (const event of agent.run(inputs[format])) events.push(event)

        expect(events.at(-1), format).toMatchObject({ type: 'run.finished', stopReason: 'end' })
        expect(
          sent.map(({ url }) => new URL(url).origin),
          format,
        ).toEqual(['https://api.example.invalid'])
        expect(sent[0]?.text, format).toContain(JSON.stringify(IMAGE_URL))
        if (format !== 'chat') expect(sent[0]?.text, format).toContain(JSON.stringify(PDF_URL))
      }
      expect(denial.attempts).toEqual([])
    } finally {
      denial.restore()
    }
  })
})

// A compact check of a value against the vendored Open Responses excerpt: the JSON Schema
// keywords `responses-schema.test.ts` (FR-OR2) reads, the same way.
type Schema = { readonly [keyword: string]: unknown }

const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const schemaOf = (value: unknown): Schema => (isObject(value) ? value : {})
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
const typeOf = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : Number.isInteger(value)
        ? 'integer'
        : typeof value

async function createResponseBody() {
  const path = '../fixtures/open-responses-2026-04-24/openapi-excerpt.json'
  const root = schemaOf(
    JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')),
  )
  const schemas = schemaOf(schemaOf(root.components).schemas)
  const resolve = (ref: unknown): Schema =>
    schemaOf(schemas[typeof ref === 'string' ? ref.replace('#/components/schemas/', '') : ''])
  const check = (value: unknown, schema: Schema, path: string): string[] => {
    if (schema.$ref !== undefined) return check(value, resolve(schema.$ref), path)
    const problems = listOf(schema.allOf).flatMap((nested) => check(value, schemaOf(nested), path))
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      if (schema[keyword] === undefined) continue
      const matched = listOf(schema[keyword]).filter(
        (nested) => check(value, schemaOf(nested), path).length === 0,
      ).length
      if (matched === 0 || (keyword === 'oneOf' && matched > 1)) {
        problems.push(`${path}: matches ${matched} ${keyword} branches`)
      }
    }
    if (schema.type !== undefined) {
      const types = listOf(Array.isArray(schema.type) ? schema.type : [schema.type])
      const actual = typeOf(value)
      if (!types.some((type) => type === actual || (type === 'number' && actual === 'integer'))) {
        return [...problems, `${path}: expected ${types.join(' or ')}, got ${actual}`]
      }
    }
    if (schema.enum !== undefined && !listOf(schema.enum).includes(value)) {
      problems.push(`${path}: ${JSON.stringify(value)} is not in its enum`)
    }
    if ('const' in schema && schema.const !== value) problems.push(`${path}: not its const`)
    if (isObject(value)) {
      for (const field of listOf(schema.required)) {
        if (typeof field === 'string' && !(field in value))
          problems.push(`${path}.${field}: missing`)
      }
      for (const [field, nested] of Object.entries(schemaOf(schema.properties))) {
        if (field in value)
          problems.push(...check(value[field], schemaOf(nested), `${path}.${field}`))
      }
    }
    if (Array.isArray(value) && schema.items !== undefined) {
      value.forEach((item, index) => {
        problems.push(...check(item, schemaOf(schema.items), `${path}[${index}]`))
      })
    }
    return problems
  }
  const post = schemaOf(schemaOf(schemaOf(root.paths)['/responses']).post)
  const body = schemaOf(schemaOf(schemaOf(post.requestBody).content)['application/json']).schema
  const declared = resolve(schemaOf(body).$ref)
  return { validate: (value: unknown) => check(value, declared, 'body') }
}
