// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The live smoke cases (test/live/smoke.live.ts), replayed offline from the cassettes they
// recorded against Scaleway Generative APIs under test/cassettes/live/<case>/. Each test sends
// the exact request the live case sent, so recordReplay matches it, and asserts what the real
// API returned. The project id in the base URL is a placeholder: the recorder redacts it from
// the cassette URLs. The chat-json-schema-strict cassette is a raw request outside the adapter,
// kept as documentation only.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { type AgentEvent, defineAgent, type ModelStreamPart, type Tool } from '@lugos/core'
import { fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { openAICompatible } from '../../src/index.ts'

const baseURL = 'https://api.scaleway.ai/00000000-0000-4000-8000-000000000000/v1'
const CHAT_MODEL = 'mistral-small-3.2-24b-instruct-2506'
const EMBEDDING_MODEL = 'qwen3-embedding-8b'
const TRANSCRIPTION_MODEL = 'whisper-large-v3'

const liveDir = (name: string) =>
  fileURLToPath(new URL(`../cassettes/live/${name}`, import.meta.url))

/** A provider over the live cassettes of one case, and the requests it received. */
function replayCase(name: string) {
  const replay = recordReplay({ dir: liveDir(name), mode: 'replay' })
  const sent: Request[] = []
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push(request.clone())
    return replay(request)
  }
  const provider = openAICompatible({ name: 'scaleway', baseURL, apiKey: () => 'test', fetch })
  return { provider, sent }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

async function collect(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

/** One second of a 440 Hz tone, byte for byte the audio the live transcription case sent. */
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

const CITY_SCHEMA = {
  type: 'object',
  properties: { city: { type: 'string' }, country: { type: 'string' } },
  required: ['city', 'country'],
  additionalProperties: false,
} as const

/** The json-schema case's request, exactly as the live case sent it. */
async function streamCity() {
  const { provider, sent } = replayCase('chat-json-schema')
  const parts = await collect(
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
      signal: new AbortController().signal,
    }),
  )
  return { parts, sent }
}

describe('live cassettes, replayed offline', () => {
  it('given the live chat-tool cassettes, when the agent runs, then it calls get_weather with the recorded input, ends with the recorded answer and sums the usage of both model calls', async () => {
    const { provider, sent } = replayCase('chat-tool')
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

    const run = agent.run('What is the weather in Paris right now?', {
      signal: new AbortController().signal,
    })
    const events: AgentEvent[] = []
    for await (const event of run) events.push(event)
    const result = await run.result

    expect(sent).toHaveLength(2)
    expect(result.error).toBeUndefined()
    expect(result.stopReason).toBe('end')
    // The arguments arrived in two fragments, `{"city": "Paris"` then `}`.
    expect(inputs).toEqual([{ city: 'Paris' }])
    expect(events.filter((event) => event.type === 'tool.result')).toHaveLength(1)
    expect(result.output).toBe('The weather in Paris is light rain with a temperature of 9°C.')
    // Each model call reported usage in a final chunk with no choices: 105 + 146 and 12 + 16.
    expect(result.usage).toEqual({ inputTokens: 251, outputTokens: 28 })
  })

  it('FR-P1: given the live chat-json-schema cassette, with usage in a final chunk, when it is streamed, then text deltas, the last reported usage and the mapped finish reason come out', async () => {
    const { parts } = await streamCity()

    expect(parts.filter((part) => part.type === 'text-delta').length).toBeGreaterThan(1)
    expect(parts.at(-1)).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: { inputTokens: 12, outputTokens: 15 },
    })
  })

  it("FR-P3: given responseFormat json and the live chat-json-schema cassette, when the request is sent, then its body contains response_format { type: 'json_schema', … } and stream_options.include_usage, and the reply is JSON with the required keys", async () => {
    const { parts, sent } = await streamCity()

    expect(sent).toHaveLength(1)
    const body: unknown = JSON.parse((await sent[0]?.text()) ?? '')
    expect(body).toMatchObject({
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'output', schema: CITY_SCHEMA },
      },
      stream: true,
      stream_options: { include_usage: true },
    })
    const text = parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('')
    expect(JSON.parse(text)).toEqual({ city: 'Paris', country: 'France' })
  })

  it('FR-P7: given the live embeddings cassette, when embed runs, then two vectors of 4,096 dimensions come out in input order', async () => {
    const { provider, sent } = replayCase('embeddings')
    const response = await provider.embedding(EMBEDDING_MODEL).embed({
      values: ['The cat sleeps on the sofa.', 'Le chat dort sur le canapé.'],
      signal: new AbortController().signal,
    })

    expect(sent).toHaveLength(1)
    expect(response.embeddings.map((vector) => vector.length)).toEqual([4096, 4096])
    expect(response.embeddings.flat().every(Number.isFinite)).toBe(true)
    expect(response.usage).toEqual({ inputTokens: 18 })

    // Input order: the vector at position i is the one the API returned with `index: i`.
    const file = `${liveDir('embeddings')}/001-post-00000000-0000-4000-8000-000000000000-v1-embeddings.json`
    const cassette: unknown = JSON.parse(await readFile(file, 'utf8'))
    const raw: unknown =
      isRecord(cassette) &&
      isRecord(cassette.response) &&
      typeof cassette.response.body === 'string'
        ? JSON.parse(cassette.response.body)
        : undefined
    const data = isRecord(raw) && Array.isArray(raw.data) ? raw.data : []
    const byIndex = (index: number) =>
      data.find((entry) => isRecord(entry) && entry.index === index)?.embedding
    expect(data).toHaveLength(2)
    expect(response.embeddings).toEqual([byIndex(0), byIndex(1)])
  })

  it('FR-P8: given the live transcription cassette, when transcribe runs, then a multipart body with file and model is sent, and the text, the language and the returned segments come out', async () => {
    const { provider, sent } = replayCase('transcription')
    const response = await provider.transcription(TRANSCRIPTION_MODEL).transcribe({
      audio: toneWav(),
      mediaType: 'audio/wav',
      signal: new AbortController().signal,
    })

    expect(sent).toHaveLength(1)
    expect(sent[0]?.headers.get('content-type')).toMatch(/^multipart\/form-data; ?boundary=/)
    const form = await sent[0]?.formData()
    expect(form?.get('model')).toBe(TRANSCRIPTION_MODEL)
    expect(form?.get('response_format')).toBe('verbose_json')
    expect(form?.get('file')).toBeInstanceOf(Blob)
    expect(response).toEqual({
      text: '.',
      language: 'en',
      segments: [{ start: 0, end: 1, text: '.' }],
    })
  })
})
