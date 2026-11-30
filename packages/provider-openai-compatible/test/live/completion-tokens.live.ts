// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-1n9 (approved 30 Nov, 16:31, Q1): one live session against Scaleway Generative APIs that
// asks whether the endpoint honours `max_completion_tokens` and enforces `tool_choice`. It reaches
// the real network, so only `scripts/ci-local.sh live completion-tokens` runs it, with
// bunfig.live.toml (no suite-wide denyNetwork) and SCW_SECRET_KEY passed from the caller's
// environment. Its name does not match `*.test.ts`, so the default suites never pick it up.
// Each case records real cassettes under test/cassettes/live-m4/<case>/ and keeps observations in
// observations.json beside them. The observations are data, not assertions: a provider that
// ignores a field does not fail the session; a case fails only when no response arrived.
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

const CHAT_MODEL = 'mistral-small-3.2-24b-instruct-2506'
const TIMEOUT = 120_000
/** The output limit of cases a and b: far below what the prompt asks for. */
const LIMIT = 16
const ESSAY_PROMPT = 'Write a 300-word essay about the sea.'
const NO_TOOL_PROMPT = 'Reply with a plain sentence. Do not call any tool.'
const REQUIRED_REPEATS = 3

const LIVE_DIR = fileURLToPath(new URL('../cassettes/live-m4', import.meta.url))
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
    throw new Error(
      'live: SCW_SECRET_KEY is not set; run `scripts/ci-local.sh live completion-tokens`',
    )
  }
  return key
}

const maxTokensProvider = openAICompatible({ name: 'scaleway', baseURL, apiKey, fetch: liveFetch })
const completionTokensProvider = openAICompatible({
  name: 'scaleway',
  baseURL,
  apiKey,
  fetch: liveFetch,
  maxTokensField: 'max_completion_tokens',
})

/** What one real exchange showed, without any header value or credential. */
type Exchange = {
  readonly path: string
  readonly status: number
  /** The request fields this session asks about, read from the body that was sent. */
  readonly sent: Readonly<Record<string, unknown>>
  readonly body: string
}

const SENT_FIELDS = ['max_tokens', 'max_completion_tokens', 'tool_choice', 'temperature'] as const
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
  return Object.fromEntries(SENT_FIELDS.filter((name) => name in value).map((n) => [n, value[n]]))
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

/** Case a or b: one chat model call asking for far more text than the limit allows. */
async function limitCase(name: string, model: ModelPort): Promise<void> {
  await startCase(name)
  const parts: ModelStreamPart[] = []
  let thrown: unknown
  try {
    for await (const part of model.stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: ESSAY_PROMPT }] }],
      tools: [],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      maxOutputTokens: LIMIT,
      temperature: 0,
      signal: signal(),
    })) {
      parts.push(part)
    }
  } catch (error) {
    thrown = errorText(error)
  }
  const last = parts.at(-1)
  const outputTokens = last?.type === 'finish' ? last.usage?.outputTokens : undefined
  const first = exchanges.get(name)?.[0]
  observe(name, {
    httpStatus: first?.status,
    // A 400 means the endpoint refuses the field; its body says why and holds no credential.
    errorBody: first === undefined || first.status < 400 ? undefined : first.body.slice(0, 500),
    finishReason: last?.type === 'finish' ? last.finishReason : undefined,
    streamError: last?.type === 'error' ? errorText(last.error) : undefined,
    thrown,
    outputTokens,
    withinLimit: outputTokens === undefined ? undefined : outputTokens <= LIMIT,
    text: parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join(''),
  })

  expect(first?.status).toBeGreaterThanOrEqual(200)
}

/** Case c or d: an agent in tool-only mode, asked not to call its only tool. */
async function toolChoiceCase(name: string, toolChoice: ToolChoice): Promise<void> {
  await startCase(name)
  const inputs: unknown[] = []
  const answer: Tool = {
    name: 'answer',
    description: 'Gives the answer to the user.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    effect: 'read',
    execute: (input) => {
      inputs.push(input)
      return input
    },
  }
  const agent = defineAgent({
    name: 'live-tool-choice',
    model: atTemperature(maxTokensProvider.chat(CHAT_MODEL), 0),
    tools: [answer],
    endOn: 'answer',
    toolChoice,
    budget: { maxSteps: 2, maxOutputTokens: 100 },
    clock: fixedClock(Date.UTC(2026, 10, 30)),
    ids: sequentialIds(`${name}-`),
  })
  const run = agent.run(NO_TOOL_PROMPT, { signal: signal() })
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  const result = await run.result
  observe(name, {
    stopReason: result.stopReason,
    error: result.error,
    endedViaTool: result.stopReason === 'end' && inputs.length > 0,
    toolInputs: inputs,
    usage: result.usage,
  })

  expect(exchanges.get(name)?.[0]?.status).toBeGreaterThanOrEqual(200)
  expect(events.at(-1)?.type).toMatch(/^run\./)
}

describe('live check of max_completion_tokens and tool_choice against Scaleway (lugos-1n9)', () => {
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
    'max_tokens: the default field, a limit of 16 tokens and a prompt asking for 300 words',
    () => limitCase('max-tokens', maxTokensProvider.chat(CHAT_MODEL)),
    TIMEOUT,
  )

  it(
    'max_completion_tokens: the same request with the limit in max_completion_tokens',
    () => limitCase('max-completion-tokens', completionTokensProvider.chat(CHAT_MODEL)),
    TIMEOUT,
  )

  for (let repeat = 1; repeat <= REQUIRED_REPEATS; repeat++) {
    it(
      `tool_choice required (${repeat}/${REQUIRED_REPEATS}): a prompt that asks for no tool call`,
      () => toolChoiceCase(`tool-choice-required-${repeat}`, 'required'),
      TIMEOUT,
    )
  }

  it(
    'tool_choice named: the same prompt with the answer tool named',
    () => toolChoiceCase('tool-choice-named', { type: 'tool', name: 'answer' }),
    TIMEOUT,
  )

  it('no-secret-on-disk: no file under cassettes/live-m4 holds the key or the project id', async () => {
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
