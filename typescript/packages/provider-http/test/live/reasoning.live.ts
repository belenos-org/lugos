// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M8 T7 (P4, approved 2 Dec, 13:19): one live session against Scaleway Generative APIs, asking
// what ADR 0012 (sections 3b and 7) could not settle offline: whether a reasoning model returns
// reasoning items with `encrypted_content` when `include` asks for them, whether the endpoint
// accepts `include`, and whether it accepts those items sent back in a tool loop. Only
// `scripts/ci-local.sh live reasoning` runs it, with bunfig.live.toml and SCW_SECRET_KEY passed
// from the caller's environment. Its cassettes go under test/cassettes/live-m8/reasoning/<case>/.
// Observations are data, not assertions: a case fails only when no response arrived.
import { readdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineAgent, type ModelPort, type ModelStreamPart, type Tool } from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { afterAll, describe, expect, it } from 'vitest'
import { httpProvider } from '../../src/index.ts'
import { eventsOf, liveSession, refusalOf } from './recording.ts'

const MODEL = 'gpt-oss-120b'
const TIMEOUT = 120_000
const SYSTEM = 'You are a terse assistant. Answer in one short sentence.'
const INCLUDE = { include: ['reasoning.encrypted_content'] }
const DIR = fileURLToPath(new URL('../cassettes/live-m8/reasoning', import.meta.url))
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const PROJECT_PLACEHOLDER = '00000000-0000-4000-8000-000000000000'
const projectId = process.env.SCW_PROJECT_ID ?? ''
const baseURL =
  process.env.LUGOS_LIVE_BASE_URL ||
  (projectId === '' ? 'https://api.scaleway.ai/v1' : `https://api.scaleway.ai/${projectId}/v1`)

/** Read at each request, never stored: the key stays in the environment of this process. */
function apiKey(): string {
  const key = process.env.SCW_SECRET_KEY
  if (key === undefined || key === '') {
    throw new Error('live: SCW_SECRET_KEY is not set; run `scripts/ci-local.sh live reasoning`')
  }
  return key
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** The kinds of input items sent, never their text: `message:user`, `reasoning`... */
function kinds(body: Record<string, unknown>): unknown {
  const input = Array.isArray(body.input) ? body.input : []
  return input.map((item) =>
    isRecord(item)
      ? [item.type, item.role].filter((part) => typeof part === 'string').join(':')
      : '?',
  )
}

const session = liveSession(DIR, ['include', 'store', 'tool_choice'], kinds)
const provider = httpProvider({
  name: 'scaleway',
  baseURL,
  apiKey,
  fetch: session.fetch.bind(session),
})
const signal = () => AbortSignal.timeout(TIMEOUT - 10_000)

/** The reasoning items each response finished, by shape only: never their text. */
const reasoningItems = (name: string) =>
  session.exchanges(name).map(({ body }) =>
    eventsOf(body).flatMap((event) => {
      const item = event.type === 'response.output_item.done' ? event.item : undefined
      if (!isRecord(item) || item.type !== 'reasoning') return []
      return [
        {
          encrypted: typeof item.encrypted_content === 'string',
          content: Array.isArray(item.content) ? item.content.length : null,
          summary: Array.isArray(item.summary) ? item.summary.length : null,
        },
      ]
    }),
  )

/** An agent over `model` that calls get_weather, then answers from its result. */
async function toolLoop(name: string, model: ModelPort): Promise<void> {
  await session.start(name)
  const parts: ModelStreamPart[] = []
  const weather: Tool = {
    name: 'get_weather',
    description: 'Gives the weather of a city.',
    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    effect: 'read',
    execute: () => ({ city: 'Paris', sky: 'sunny', celsius: 21 }),
  }
  const agent = defineAgent({
    name: 'live-reasoning',
    model: {
      id: model.id,
      async *stream(request) {
        for await (const part of model.stream({ ...request, temperature: 0 })) {
          parts.push(part)
          yield part
        }
      },
    },
    instructions: `${SYSTEM} Use the get_weather tool, then answer from its result.`,
    tools: [weather],
    budget: { maxSteps: 3, maxOutputTokens: 600 },
    clock: fixedClock(Date.UTC(2026, 11, 2)),
    ids: sequentialIds(`${name}-`),
  })
  const result = await agent.run('What is the weather in Paris?', { signal: signal() }).result
  const statuses = session.exchanges(name).map(({ status }) => status)
  session.observe(name, {
    stopReason: result.stopReason,
    error: result.error,
    providerData: parts.filter((part) => part.type === 'provider-data').length,
    reasoningItems: reasoningItems(name),
    // The second request carries the reasoning items sent back, if any came.
    sentBack: session.exchanges(name)[1]?.sent.kinds,
    secondAccepted: statuses.length >= 2 ? statuses[1] === 200 : undefined,
    errorBody: refusalOf(session.exchanges(name)),
    output: result.output,
    usage: result.usage,
  })
  expect(statuses[0]).toBeGreaterThanOrEqual(200)
}

describe('live check of Open Responses reasoning items against Scaleway (M8 T7)', () => {
  afterAll(async () => {
    // Recorded file names may hold the project id: replace it, as the M7 session does.
    for (const entry of await readdir(DIR, { recursive: true }).catch(() => [])) {
      const renamed = entry.replace(UUID, PROJECT_PLACEHOLDER)
      if (renamed !== entry) await rename(join(DIR, entry), join(DIR, renamed))
    }
    await session.write()
  })

  it(
    'with include: reasoning items with encrypted_content, sent back in the tool loop',
    () => toolLoop('with-include', provider.responses(MODEL, { body: INCLUDE })),
    TIMEOUT,
  )

  it(
    'without include: what the reasoning items hold when nothing asks for encrypted_content',
    () => toolLoop('without-include', provider.responses(MODEL)),
    TIMEOUT,
  )

  it(
    'raw text sent back: reasoningText on, without include (ADR 0012, amendment of 2 Dec)',
    () => toolLoop('raw-text', provider.responses(MODEL, { reasoningText: true })),
    TIMEOUT,
  )

  it('no-secret-on-disk: no file under cassettes/live-m8/reasoning holds the key or the project id', async () => {
    // Only file names are reported, never the key.
    expect(await session.leaks([apiKey(), projectId])).toEqual([])
  })
})
