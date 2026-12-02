// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M7 T6, Q1 (approved 2 Dec, 10:27): one live session against Scaleway Generative APIs that asks
// whether its `/v1/responses` endpoint accepts what the stateless `responses` model sends (ADR
// 0011, section 5): a `system` input item, `function_call` and `function_call_output` items in a
// tool loop, a named `tool_choice` and `max_output_tokens` below 16. It reaches the real network,
// so only `scripts/ci-local.sh live responses` runs it, with bunfig.live.toml (no suite-wide
// denyNetwork) and SCW_SECRET_KEY passed from the caller's environment. Its name does not match
// `*.test.ts`, so the default suites never pick it up. Each case records real cassettes under
// test/cassettes/live-m7/<case>/ and keeps observations in observations.json beside them. The
// observations are data, not assertions: a refused field does not fail the session; a case fails
// only when no response arrived.
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type AgentEvent,
  defineAgent,
  type ModelPort,
  type ModelStreamPart,
  type Tool,
  type ToolChoice,
} from '@lugos/core'
import { type Fetch, fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { afterAll, describe, expect, it } from 'vitest'
import { openAICompatible } from '../../src/index.ts'

// The model Scaleway serves on /v1/responses; the chat model there answers 422 route_not_supported
// (first session, 2 Dec), kept as the `route-chat-model` case.
const MODEL = 'gpt-oss-120b'
const CHAT_MODEL = 'mistral-small-3.2-24b-instruct-2506'
const TIMEOUT = 120_000
const SYSTEM = 'You are a terse assistant. Answer in one short sentence.'

const LIVE_DIR = fileURLToPath(new URL('../cassettes/live-m7', import.meta.url))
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
    throw new Error('live: SCW_SECRET_KEY is not set; run `scripts/ci-local.sh live responses`')
  }
  return key
}

const provider = openAICompatible({ name: 'scaleway', baseURL, apiKey, fetch: liveFetch })

/** What one real exchange showed, without any header value or credential. */
type Exchange = {
  readonly path: string
  readonly status: number
  /** The request fields this session asks about, read from the body that was sent. */
  readonly sent: Readonly<Record<string, unknown>>
  readonly body: string
}

const SENT_FIELDS = ['store', 'max_output_tokens', 'tool_choice', 'temperature'] as const
const observations: Record<string, unknown> = {}
const exchanges = new Map<string, Exchange[]>()
let currentCase = ''

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** The fields of SENT_FIELDS that a request body carries; nothing else is kept. */
function sentFields(body: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return {}
  }
  if (!isRecord(value)) return {}
  const fields = Object.fromEntries(
    SENT_FIELDS.filter((name) => name in value).map((n) => [n, value[n]]),
  )
  // The kinds of input items sent, never their text: `message:system`, `function_call_output`...
  const input = Array.isArray(value.input) ? value.input : []
  const items = input.map((item) =>
    isRecord(item)
      ? [item.type, item.role].filter((part) => typeof part === 'string').join(':')
      : '?',
  )
  return { ...fields, inputItems: items }
}

/** The real fetch, recording what each request sent and each response showed for the case. */
const observingFetch: Fetch = async (input, init) => {
  const request = new Request(input, init)
  const sent = sentFields(await request.clone().text())
  const response = await globalThis.fetch(request)
  const list = exchanges.get(currentCase) ?? []
  const path = new URL(request.url).pathname
  list.push({
    // The project id is not a secret, but it has no place in a log.
    path: projectId === '' ? path : path.replace(projectId, '{project}'),
    status: response.status,
    sent,
    body: await response.clone().text(),
  })
  exchanges.set(currentCase, list)
  return response
}

let recorder: Fetch | undefined

/** The fetch the providers use: recordReplay in record mode, around the real fetch. */
function liveFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (recorder === undefined) throw new Error('live: no case is recording')
  return recorder(input, init)
}

/** Starts a case: clears its cassette folder and records every exchange into it. */
async function startCase(name: string): Promise<void> {
  const dir = join(LIVE_DIR, name)
  await rm(dir, { recursive: true, force: true })
  currentCase = name
  recorder = recordReplay({ dir, mode: 'record', fetch: observingFetch })
}

/** Logs and keeps one observation; values here are never secrets. */
function observe(name: string, value: Record<string, unknown>): void {
  const entry = {
    ...value,
    exchanges: (exchanges.get(name) ?? []).map(({ path, status, sent }) => ({
      path,
      status,
      sent,
    })),
  }
  observations[name] = entry
  console.log(`[live] ${name}: ${JSON.stringify(entry, null, 2)}`)
}

const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : error

/** The model at a fixed temperature: the agent has no temperature option of its own. */
const atTemperature = (model: ModelPort, temperature: number): ModelPort => ({
  id: model.id,
  stream: (request) => model.stream({ ...request, temperature }),
})

const signal = () => AbortSignal.timeout(TIMEOUT - 10_000)

async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? files(join(directory, entry.name))
        : Promise.resolve([join(directory, entry.name)]),
    ),
  )
  return nested.flat()
}

/** The recorder redacts project ids in URLs and bodies; only cassette file names keep them. */
async function scrubFileNames(): Promise<void> {
  for (const file of await files(LIVE_DIR)) {
    const name = file.slice(LIVE_DIR.length)
    const renamed = name.replace(UUID, PROJECT_PLACEHOLDER)
    if (renamed !== name) await rename(file, join(LIVE_DIR, renamed))
  }
}

/** The first exchange's error body, when the endpoint refused the request. */
const refusal = (name: string) => {
  const first = exchanges.get(name)?.[0]
  return first === undefined || first.status < 400 ? undefined : first.body.slice(0, 500)
}

/** Case a or c: one model call, read part by part. */
async function streamCase(
  name: string,
  options: {
    readonly maxOutputTokens?: number
    readonly toolChoice?: ToolChoice
    readonly model?: string
  },
): Promise<void> {
  await startCase(name)
  const parts: ModelStreamPart[] = []
  let thrown: unknown
  const weather = {
    name: 'get_weather',
    description: 'Gives the weather of a city.',
    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  }
  try {
    for await (const part of provider.responses(options.model ?? MODEL).stream({
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: [{ type: 'text', text: 'What is the weather in Paris?' }] },
      ],
      tools: options.toolChoice === undefined ? [] : [weather],
      toolChoice: options.toolChoice ?? 'auto',
      responseFormat: { type: 'text' },
      ...(options.maxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: options.maxOutputTokens }),
      temperature: 0,
      signal: signal(),
    })) {
      parts.push(part)
    }
  } catch (error) {
    thrown = errorText(error)
  }
  const last = parts.at(-1)
  observe(name, {
    httpStatus: exchanges.get(name)?.[0]?.status,
    errorBody: refusal(name),
    finishReason: last?.type === 'finish' ? last.finishReason : undefined,
    usage: last?.type === 'finish' ? last.usage : undefined,
    streamError: last?.type === 'error' ? errorText(last.error) : undefined,
    thrown,
    toolCalls: parts.flatMap((part) =>
      part.type === 'tool-call' ? [{ name: part.name, input: part.input }] : [],
    ),
    text: parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join(''),
  })

  expect(exchanges.get(name)?.[0]?.status).toBeGreaterThanOrEqual(200)
}

/** Case b: an agent whose model calls a tool, then answers from its result. */
async function toolLoopCase(name: string): Promise<void> {
  await startCase(name)
  const inputs: unknown[] = []
  const weather: Tool = {
    name: 'get_weather',
    description: 'Gives the weather of a city.',
    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    effect: 'read',
    execute: (input) => {
      inputs.push(input)
      return { city: 'Paris', sky: 'sunny', celsius: 21 }
    },
  }
  const agent = defineAgent({
    name: 'live-responses',
    model: atTemperature(provider.responses(MODEL), 0),
    instructions: `${SYSTEM} Use the get_weather tool, then answer from its result.`,
    tools: [weather],
    budget: { maxSteps: 3, maxOutputTokens: 300 },
    clock: fixedClock(Date.UTC(2026, 11, 2)),
    ids: sequentialIds(`${name}-`),
  })
  const run = agent.run('What is the weather in Paris?', { signal: signal() })
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  const result = await run.result
  const statuses = (exchanges.get(name) ?? []).map(({ status }) => status)
  observe(name, {
    stopReason: result.stopReason,
    error: result.error,
    toolInputs: inputs,
    // The second request carries the function_call and function_call_output items.
    toolResultAccepted: statuses.length >= 2 ? statuses[1] === 200 : undefined,
    errorBody:
      statuses[1] !== undefined && statuses[1] >= 400
        ? exchanges.get(name)?.[1]?.body.slice(0, 500)
        : refusal(name),
    output: result.output,
    usage: result.usage,
  })

  expect(exchanges.get(name)?.[0]?.status).toBeGreaterThanOrEqual(200)
  expect(events.at(-1)?.type).toMatch(/^run\./)
}

describe('live check of the Open Responses model against Scaleway (M7 Q1)', () => {
  afterAll(async () => {
    await mkdir(LIVE_DIR, { recursive: true })
    await scrubFileNames()
    await writeFile(
      join(LIVE_DIR, 'observations.json'),
      `${JSON.stringify(observations, null, 2)}\n`,
    )
    console.log(`[live] cassettes and observations.json written under ${LIVE_DIR}`)
  })

  it(
    'route on a chat model: the same text request to mistral-small',
    () => streamCase('route-chat-model', { model: CHAT_MODEL }),
    TIMEOUT,
  )

  it('text: a system input item and a question, no tool', () => streamCase('text', {}), TIMEOUT)

  it(
    'tool loop: a tool call, its function_call_output, then the answer',
    () => toolLoopCase('tool-loop'),
    TIMEOUT,
  )

  it(
    'named tool_choice: the get_weather tool named',
    () => streamCase('tool-choice-named', { toolChoice: { type: 'tool', name: 'get_weather' } }),
    TIMEOUT,
  )

  it(
    'max_output_tokens 8: below the standard minimum of 16, sent as is',
    () => streamCase('max-output-tokens-8', { maxOutputTokens: 8 }),
    TIMEOUT,
  )

  it('no-secret-on-disk: no file under cassettes/live-m7 holds the key or the project id', async () => {
    const key = apiKey()
    const leaks: string[] = []
    for (const file of await files(LIVE_DIR)) {
      const text = await readFile(file, 'utf8')
      const shown = file.slice(LIVE_DIR.length + 1)
      if (text.includes(key)) leaks.push(`${shown}: the key`)
      if (projectId !== '' && text.includes(projectId)) leaks.push(`${shown}: the project id`)
    }
    // Only file names are reported, never the key.
    expect(leaks).toEqual([])
  })
})
