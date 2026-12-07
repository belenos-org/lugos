// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M8 T7 (P4, approved 2 Dec, 13:19): one live session against the Messages API, with the
// maintainer's key, asking what ADR 0012 (sections 3 and 7) could not settle offline: which
// header an API key goes in; whether thinking blocks sent back in a tool loop are accepted;
// whether `metadata.user_id` through `body` is accepted; and what the cache usage fields report.
// It reaches the real network, so only `scripts/ci-local.sh live messages` runs it, with
// bunfig.live.toml and ANTHROPIC_API_KEY passed from the caller's environment. Its cassettes go
// under test/cassettes/live-m8/messages/<case>/. Observations are data, not assertions: a case
// fails only when no response arrived.
import { fileURLToPath } from 'node:url'
import { defineAgent, type ModelPort, type ModelStreamPart, type Tool } from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { afterAll, describe, expect, it } from 'vitest'
import { httpProvider } from '../../src/index.ts'
import { eventsOf, liveSession, refusalOf } from './recording.ts'

const MODEL = process.env.LUGOS_LIVE_MESSAGES_MODEL || 'claude-opus-5-5'
const baseURL = process.env.LUGOS_LIVE_MESSAGES_BASE_URL || 'https://api.anthropic.com/v1'
const TIMEOUT = 180_000
const MAX_TOKENS = 4096
const SYSTEM = 'You are a terse assistant. Answer in one short sentence.'
const DIR = fileURLToPath(new URL('../cassettes/live-m8/messages', import.meta.url))

/** Read at each request, never stored: the key stays in the environment of this process. */
function key(): string {
  const value = process.env.ANTHROPIC_API_KEY
  if (value === undefined || value === '') {
    throw new Error('live: ANTHROPIC_API_KEY is not set; run `scripts/ci-local.sh live messages`')
  }
  return value
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Each message's role and the types of its blocks, never their text. */
function kinds(body: Record<string, unknown>): unknown {
  const messages = Array.isArray(body.messages) ? body.messages : []
  return messages.map((message) => {
    if (!isRecord(message)) return '?'
    const blocks = Array.isArray(message.content) ? message.content : []
    return `${String(message.role)}: ${blocks.map((block) => (isRecord(block) ? block.type : '?')).join(', ')}`
  })
}

const session = liveSession(DIR, ['max_tokens', 'tool_choice', 'metadata', 'cache_control'], kinds)
const fetch = session.fetch.bind(session)
/** The documented header for an API key. */
const withHeader = httpProvider({
  name: 'live',
  baseURL,
  headers: () => ({ 'x-api-key': key() }),
  fetch,
})
const signal = () => AbortSignal.timeout(TIMEOUT - 10_000)

/** The raw usage of each exchange's `message_start`, as the server sent it. */
const rawUsage = (name: string) =>
  session.exchanges(name).map(({ body }) => {
    const start = eventsOf(body).find((event) => event.type === 'message_start')
    return isRecord(start?.message) ? start.message.usage : undefined
  })

/** One model call, read part by part. */
async function streamCase(
  name: string,
  model: ModelPort,
  system = SYSTEM,
): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  let thrown: unknown
  try {
    for await (const part of model.stream({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: 'What is the capital of France?' }] },
      ],
      tools: [],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      signal: signal(),
    })) {
      parts.push(part)
    }
  } catch (error) {
    thrown = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  }
  const last = parts.at(-1)
  session.observe(name, {
    errorBody: refusalOf(session.exchanges(name)),
    finish: last?.type === 'finish' ? last : undefined,
    streamError: last?.type === 'error' ? String(last.error) : undefined,
    thrown,
    providerData: parts.filter((part) => part.type === 'provider-data').length,
    text: parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join(''),
    rawUsage: rawUsage(name),
  })
  return parts
}

/** An agent whose model calls get_weather, then answers; `extra` joins the body. */
const WEATHER: Readonly<Record<string, { sky: string; celsius: number }>> = {
  Paris: { sky: 'sunny', celsius: 21 },
  Lyon: { sky: 'cloudy', celsius: 17 },
  Marseille: { sky: 'windy', celsius: 19 },
}
const PLAN =
  'Which of Paris, Lyon and Marseille is best for a picnic today? Weigh sky and temperature, look up each city with its own get_weather call, one at a time, and justify the choice.'

async function toolLoopCase(
  name: string,
  extra: Record<string, unknown> = {},
  question = 'What is the weather in Paris?',
): Promise<void> {
  await session.start(name)
  const parts: ModelStreamPart[] = []
  const base = withHeader.messages(MODEL, {
    maxTokens: MAX_TOKENS,
    body: { metadata: { user_id: 'live-user-hash-1' }, ...extra },
  })
  const inputs: unknown[] = []
  const weather: Tool = {
    name: 'get_weather',
    description: 'Gives the weather of a city.',
    inputSchema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
    effect: 'read',
    execute: (input) => {
      inputs.push(input)
      const city = String((input as { city?: unknown }).city ?? '')
      return { city, ...(WEATHER[city] ?? { sky: 'unknown', celsius: null }) }
    },
  }
  const agent = defineAgent({
    name: 'live-messages',
    model: {
      id: base.id,
      async *stream(request) {
        for await (const part of base.stream(request)) {
          parts.push(part)
          yield part
        }
      },
    },
    instructions: `${SYSTEM} Use the get_weather tool, then answer from its result.`,
    tools: [weather],
    budget: { maxSteps: 6 },
    clock: fixedClock(Date.UTC(2026, 11, 2)),
    ids: sequentialIds(`${name}-`),
  })
  const result = await agent.run(question, { signal: signal() }).result
  const statuses = session.exchanges(name).map(({ status }) => status)
  session.observe(name, {
    stopReason: result.stopReason,
    error: result.error,
    toolInputs: inputs,
    providerData: parts.filter((part) => part.type === 'provider-data').length,
    // The second request carries the thinking blocks, the tool_use and the tool_result.
    thinkingAccepted: statuses.length >= 2 ? statuses[1] === 200 : undefined,
    // Each request that sent a thinking block back, by index and status.
    thinkingSentBack: session
      .exchanges(name)
      .flatMap(({ status, sent }, index) =>
        JSON.stringify(sent.kinds).includes('thinking') ? [{ index, status }] : [],
      ),
    allAccepted: statuses.every((status) => status === 200),
    errorBody: refusalOf(session.exchanges(name)),
    output: result.output,
    usage: result.usage,
    rawUsage: rawUsage(name),
  })
  expect(statuses[0]).toBeGreaterThanOrEqual(200)
}

describe('live check of the Messages model (M8 T7)', () => {
  afterAll(() => session.write())

  it(
    'bearer: the API key as Authorization: Bearer',
    async () => {
      await session.start('bearer')
      const bearer = httpProvider({ name: 'live', baseURL, apiKey: key, fetch })
      await streamCase('bearer', bearer.messages(MODEL, { maxTokens: MAX_TOKENS }))
      expect(session.exchanges('bearer')[0]?.status).toBeGreaterThanOrEqual(200)
    },
    TIMEOUT,
  )

  it(
    'x-api-key: the API key in the x-api-key header',
    async () => {
      await session.start('x-api-key')
      await streamCase('x-api-key', withHeader.messages(MODEL, { maxTokens: MAX_TOKENS }))
      expect(session.exchanges('x-api-key')[0]?.status).toBeGreaterThanOrEqual(200)
    },
    TIMEOUT,
  )

  it(
    'tool loop: thinking blocks sent back with the tool result, metadata.user_id through body',
    () => toolLoopCase('tool-loop'),
    TIMEOUT,
  )

  it(
    'tool loop at high effort: a task that needs planning, so that the model thinks between tool calls',
    () => toolLoopCase('tool-loop-effort', { output_config: { effort: 'high' } }, PLAN),
    TIMEOUT,
  )

  it(
    'cache: the same long system prompt twice, with a top-level cache_control through body',
    async () => {
      await session.start('cache')
      // About 6,000 tokens of stable prefix: above every model's minimum cacheable length.
      const long = `${SYSTEM}\n${'The reference text repeats so that the prefix can be cached. '.repeat(500)}`
      const model = withHeader.messages(MODEL, {
        maxTokens: MAX_TOKENS,
        body: { cache_control: { type: 'ephemeral' } },
      })
      await streamCase('cache', model, long)
      await streamCase('cache', model, long)
      expect(session.exchanges('cache')[0]?.status).toBeGreaterThanOrEqual(200)
    },
    TIMEOUT,
  )

  it('no-secret-on-disk: no file under cassettes/live-m8/messages holds the key', async () => {
    // Only file names are reported, never the key.
    expect(await session.leaks([key()])).toEqual([])
  })
})
