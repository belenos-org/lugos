// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// D-3: the live smoke test against Scaleway Generative APIs (ADR 0002, section 9). It reaches the
// real network, so only `scripts/ci-local.sh live` runs it, with bunfig.live.toml (no suite-wide
// denyNetwork) and SCW_SECRET_KEY passed from the caller's environment. Its name does not match
// the `*.test.ts` pattern of `bun test` and Vitest, so the default suites never pick it up.
// Each case records real cassettes under test/cassettes/live/<case>/ and logs observations for
// the "still unverified" list of ADR 0002: usage in the stream, json_schema.strict, verbose_json
// segments, and the names (never the values) of rate-limit headers.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type AgentEvent, defineAgent, type ModelStreamPart, type Tool } from '@lugos/core'
import { type Fetch, fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { afterAll, describe, expect, it } from 'vitest'
import { openAICompatible } from '../../src/index.ts'

const CHAT_MODEL = 'mistral-small-3.2-24b-instruct-2506'
const EMBEDDING_MODEL = 'qwen3-embedding-8b'
const TRANSCRIPTION_MODEL = 'whisper-large-v3'
const TIMEOUT = 120_000

const LIVE_DIR = fileURLToPath(new URL('../cassettes/live', import.meta.url))
const projectId = process.env.SCW_PROJECT_ID ?? ''
const baseURL =
  process.env.LUGOS_LIVE_BASE_URL ||
  (projectId === '' ? 'https://api.scaleway.ai/v1' : `https://api.scaleway.ai/${projectId}/v1`)

/** Read at each request, never stored: the key stays in the environment of this process. */
function apiKey(): string {
  const key = process.env.SCW_SECRET_KEY
  if (key === undefined || key === '') {
    throw new Error('live: SCW_SECRET_KEY is not set; run `scripts/ci-local.sh live`')
  }
  return key
}

const provider = openAICompatible({ name: 'scaleway', baseURL, apiKey, fetch: liveFetch })

/** What one real exchange showed, without any header value or credential. */
type Exchange = {
  readonly path: string
  readonly status: number
  readonly headerNames: readonly string[]
  readonly body: string
}

const RATE_LIMIT_HEADER = /rate|limit|quota|retry-after/i
const observations: Record<string, unknown> = {}
const exchanges = new Map<string, Exchange[]>()
let currentCase = ''

/** The real fetch, recording what each response showed for the case being run. */
const observingFetch: Fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  const response = await globalThis.fetch(input, init)
  const headerNames: string[] = []
  response.headers.forEach((_value, name) => {
    headerNames.push(name)
  })
  const list = exchanges.get(currentCase) ?? []
  list.push({
    // The project id is not a secret, but it has no place in a log.
    path:
      projectId === ''
        ? new URL(url).pathname
        : new URL(url).pathname.replace(projectId, '{project}'),
    status: response.status,
    headerNames: headerNames.sort(),
    body: await response.clone().text(),
  })
  exchanges.set(currentCase, list)
  return response
}

let recorder: Fetch | undefined

/** The fetch the provider uses: recordReplay in record mode, around the real fetch. */
function liveFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (recorder === undefined) throw new Error('live: no case is recording')
  return recorder(input, init)
}

/** Starts a case: clears its cassette folder and records every exchange into it. */
async function startCase(name: string): Promise<Fetch> {
  const dir = join(LIVE_DIR, name)
  await rm(dir, { recursive: true, force: true })
  currentCase = name
  recorder = recordReplay({ dir, mode: 'record', fetch: observingFetch })
  return recorder
}

/** Logs and keeps one observation; values here are never secrets. */
function observe(name: string, value: Record<string, unknown>): void {
  const all = exchanges.get(name) ?? []
  const entry = {
    ...value,
    exchanges: all.map(({ path, status, headerNames }) => ({ path, status, headerNames })),
    rateLimitHeaderNames: [
      ...new Set(all.flatMap(({ headerNames }) => headerNames.filter(isRateLimitHeader))),
    ],
  }
  observations[name] = entry
  console.log(`[live] ${name}: ${JSON.stringify(entry, null, 2)}`)
}

/** Runs a case's model call, and on failure logs what the endpoint said before failing. */
async function attempt<T>(name: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    observe(name, { error: error instanceof Error ? `${error.name}: ${error.message}` : error })
    throw error
  }
}

const isRateLimitHeader = (name: string) => RATE_LIMIT_HEADER.test(name)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** The JSON payloads of an SSE body, skipping `[DONE]` and anything unparsable. */
function sseChunks(body: string): Record<string, unknown>[] {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter((data) => data !== '[DONE]')
    .flatMap((data) => {
      try {
        const value: unknown = JSON.parse(data)
        return isRecord(value) ? [value] : []
      } catch {
        return []
      }
    })
}

/** Where a streamed chat body reported usage: in a final chunk with no choices, inline, or not. */
function usageStyle(body: string): 'final-chunk' | 'inline' | 'absent' {
  const withUsage = sseChunks(body).filter((chunk) => isRecord(chunk.usage))
  if (withUsage.length === 0) return 'absent'
  const choices = withUsage.at(-1)?.choices
  return Array.isArray(choices) && choices.length === 0 ? 'final-chunk' : 'inline'
}

/** How many chunks carried `tool_calls` deltas, to see whether arguments arrive in fragments. */
function toolCallChunks(body: string): number {
  return sseChunks(body).filter((chunk) => {
    const choices = Array.isArray(chunk.choices) ? chunk.choices : []
    return choices.some(
      (choice) =>
        isRecord(choice) && isRecord(choice.delta) && Array.isArray(choice.delta.tool_calls),
    )
  }).length
}

const keysOf = (body: string): string[] => {
  try {
    const value: unknown = JSON.parse(body)
    return isRecord(value) ? Object.keys(value).sort() : []
  } catch {
    return []
  }
}

/** One second of a 440 Hz tone: 16 kHz, mono, 16-bit PCM, in a WAV container. */
function toneWav(seconds = 1, rate = 16_000, frequency = 440): Uint8Array {
  const samples = seconds * rate
  const bytes = new Uint8Array(44 + samples * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) {
      view.setUint8(offset + index, text.charCodeAt(index))
    }
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples * 2, true)
  for (let index = 0; index < samples; index++) {
    const sample = Math.sin((2 * Math.PI * frequency * index) / rate)
    view.setInt16(44 + index * 2, Math.round(sample * 0.3 * 32_767), true)
  }
  return bytes
}

async function collect(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

const signal = () => AbortSignal.timeout(TIMEOUT - 10_000)

const CITY_SCHEMA = {
  type: 'object',
  properties: { city: { type: 'string' }, country: { type: 'string' } },
  required: ['city', 'country'],
  additionalProperties: false,
} as const

describe('live smoke test against Scaleway Generative APIs', () => {
  afterAll(async () => {
    await mkdir(LIVE_DIR, { recursive: true })
    await writeFile(
      join(LIVE_DIR, 'observations.json'),
      `${JSON.stringify(observations, null, 2)}\n`,
    )
    console.log(`[live] cassettes and observations.json written under ${LIVE_DIR}`)
  })

  it(
    'chat-tool: an agent calls a tool, then answers from its result in a second model call',
    async () => {
      await startCase('chat-tool')
      const inputs: unknown[] = []
      const getWeather: Tool = {
        name: 'get_weather',
        description: 'The current weather in a city. The only source of weather data.',
        inputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
        effect: 'read',
        execute: (input) => {
          inputs.push(input)
          return { condition: 'light rain', temperatureC: 9 }
        },
      }
      const agent = defineAgent({
        name: 'live-smoke',
        instructions:
          'You have no weather knowledge of your own: always call get_weather before answering. Answer in one short sentence.',
        model: provider.chat(CHAT_MODEL),
        tools: [getWeather],
        budget: { maxSteps: 3, maxOutputTokens: 200 },
        clock: fixedClock(Date.UTC(2026, 10, 30)),
        ids: sequentialIds('live-'),
      })

      const run = agent.run('What is the weather in Paris right now?', { signal: signal() })
      const events: AgentEvent[] = []
      for await (const event of run) events.push(event)
      const result = await run.result

      const bodies = (exchanges.get('chat-tool') ?? []).map(({ body }) => body)
      observe('chat-tool', {
        stopReason: result.stopReason,
        error: result.error,
        usage: result.usage,
        toolInputs: inputs,
        usageStylePerModelCall: bodies.map(usageStyle),
        toolCallDeltaChunksPerModelCall: bodies.map(toolCallChunks),
        output: result.output,
      })

      expect(result.error).toBeUndefined()
      expect(inputs).toHaveLength(1)
      expect(events.some((event) => event.type === 'tool.result')).toBe(true)
      expect(bodies.length).toBeGreaterThanOrEqual(2)
      expect(result.stopReason).toBe('end')
      expect(typeof result.output).toBe('string')
      expect(result.usage.inputTokens).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  it(
    'chat-json-schema: a JSON-schema response format yields JSON with the required keys',
    async () => {
      await startCase('chat-json-schema')
      const parts = await attempt('chat-json-schema', () =>
        collect(
          provider.chat(CHAT_MODEL).stream({
            messages: [
              {
                role: 'user',
                content: [{ type: 'text', text: 'Name the capital of France and its country.' }],
              },
            ],
            tools: [],
            toolChoice: 'auto',
            responseFormat: { type: 'json', schema: CITY_SCHEMA },
            maxOutputTokens: 100,
            temperature: 0,
            signal: signal(),
          }),
        ),
      )
      const text = parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('')
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = undefined
      }
      const body = exchanges.get('chat-json-schema')?.[0]?.body ?? ''
      observe('chat-json-schema', {
        last: parts.at(-1),
        validJson: parsed !== undefined,
        keys: isRecord(parsed) ? Object.keys(parsed).sort() : [],
        usageStyle: usageStyle(body),
      })

      expect(parts.at(-1)?.type).toBe('finish')
      expect(isRecord(parsed)).toBe(true)
      expect(parsed).toEqual({ city: expect.any(String), country: expect.any(String) })
    },
    TIMEOUT,
  )

  it(
    'chat-json-schema-strict: the endpoint answers a json_schema format with strict set',
    async () => {
      // The adapter does not send `strict`; this one request, outside it, asks whether the
      // endpoint accepts the flag (ADR 0002, still unverified).
      const fetch = await startCase('chat-json-schema-strict')
      const response = await attempt('chat-json-schema-strict', () =>
        fetch(`${baseURL}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey()}` },
          body: JSON.stringify({
            model: CHAT_MODEL,
            messages: [{ role: 'user', content: 'Name the capital of France and its country.' }],
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'output', schema: CITY_SCHEMA, strict: true },
            },
            max_tokens: 100,
            temperature: 0,
          }),
          signal: signal(),
        }),
      )
      const text = await response.text()
      observe('chat-json-schema-strict', {
        status: response.status,
        strictAccepted: response.ok,
        responseKeys: keysOf(text),
        // An error body explains a refusal; it holds no credential, and is cut short anyway.
        errorBody: response.ok ? undefined : text.slice(0, 500),
      })

      expect(response.status).toBeGreaterThanOrEqual(200)
    },
    TIMEOUT,
  )

  it(
    'embeddings: two short strings give two vectors of the same positive length',
    async () => {
      await startCase('embeddings')
      const response = await attempt('embeddings', () =>
        provider.embedding(EMBEDDING_MODEL).embed({
          values: ['The cat sleeps on the sofa.', 'Le chat dort sur le canapé.'],
          signal: signal(),
        }),
      )
      const body = exchanges.get('embeddings')?.[0]?.body ?? ''
      observe('embeddings', {
        count: response.embeddings.length,
        dimensions: response.embeddings.map((vector) => vector.length),
        usage: response.usage,
        responseKeys: keysOf(body),
      })

      expect(response.embeddings).toHaveLength(2)
      const [first, second] = response.embeddings
      expect(first?.length).toBeGreaterThan(0)
      expect(second?.length).toBe(first?.length)
      expect(response.embeddings.flat().every(Number.isFinite)).toBe(true)
    },
    TIMEOUT,
  )

  it(
    'transcription: one second of a 440 Hz tone gives a transcript of the documented shape',
    async () => {
      await startCase('transcription')
      const response = await attempt('transcription', () =>
        provider.transcription(TRANSCRIPTION_MODEL).transcribe({
          audio: toneWav(),
          mediaType: 'audio/wav',
          signal: signal(),
        }),
      )
      const body = exchanges.get('transcription')?.[0]?.body ?? ''
      const raw: unknown = keysOf(body).includes('segments') ? JSON.parse(body) : undefined
      observe('transcription', {
        text: response.text,
        language: response.language,
        segmentsReturned: isRecord(raw) && Array.isArray(raw.segments),
        segmentCount: response.segments.length,
        responseKeys: keysOf(body),
      })

      expect(typeof response.text).toBe('string')
      expect(Array.isArray(response.segments)).toBe(true)
      for (const segment of response.segments) {
        expect(segment.end).toBeGreaterThanOrEqual(segment.start)
        expect(typeof segment.text).toBe('string')
      }
    },
    TIMEOUT,
  )

  it('no-key-on-disk: no file written under cassettes/live contains the key', async () => {
    const key = apiKey()
    const files = (await readdir(LIVE_DIR, { recursive: true })).filter((name) =>
      name.endsWith('.json'),
    )
    const leaks: string[] = []
    for (const name of files) {
      if ((await readFile(join(LIVE_DIR, name), 'utf8')).includes(key)) leaks.push(name)
    }
    // Only file names are reported, never the key.
    expect(leaks).toEqual([])
  })
})
