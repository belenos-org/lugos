// SPDX-License-Identifier: CECILL-C
// FR-AU1 to FR-AU5: authentication modes (ADR 0005) over hand-written cassettes.
import { fileURLToPath } from 'node:url'
import type { ModelRequest, ModelStreamPart, SerializedRunState, Tool } from '@lugos/core'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import {
  type OpenAICompatibleConfig,
  openAICompatible,
  ProviderError,
  type Resolvable,
} from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const modelId = 'mistral-small-3.2-24b-instruct-2506'

type Sent = { readonly body: string; readonly headers: Headers }

/** A fetch over the cassettes in `test/cassettes/<name>` that also records what was sent. */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ body: await request.clone().text(), headers: request.headers })
    return replay(request)
  }
  return { fetch, sent }
}

/** A provider with a recording sleep; `config` replaces any default. */
function setup(config: Omit<OpenAICompatibleConfig, 'baseURL'>) {
  const sleeps: number[] = []
  const provider = openAICompatible({
    baseURL,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0.5,
    ...config,
  })
  return { provider, sleeps }
}

const textRequest = (signal = new AbortController().signal): ModelRequest => ({
  messages: [
    { role: 'system', content: 'You are terse.' },
    { role: 'user', content: [{ type: 'text', text: 'Say hello.' }] },
  ],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = []
  for await (const item of stream) items.push(item)
  return items
}

const textOf = (parts: readonly ModelStreamPart[]) =>
  parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('')

const authorizationOf = (sent: readonly Sent[]) =>
  sent.map(({ headers }) => headers.get('authorization'))

describe('provider authentication', () => {
  it('FR-AU1: given an apiKey returning k1 then k2, and a 503 then a 200, when one model call runs, then the two attempts carry Bearer k1 and Bearer k2 and an asynchronous apiKey is awaited', async () => {
    const keys = ['k1', 'k2']
    const { fetch, sent } = cassettes('auth-retry-503')
    const { provider, sleeps } = setup({
      apiKey: async () => {
        await Promise.resolve()
        return keys.shift() ?? 'none'
      },
      fetch,
    })
    const parts = await collect(provider.chat(modelId).stream(textRequest()))

    expect(authorizationOf(sent)).toEqual(['Bearer k1', 'Bearer k2'])
    expect(sleeps).toHaveLength(1)
    expect(textOf(parts)).toBe('Hello, world.')
  })

  it('FR-AU2: given no apiKey and no authorization header, when a model call runs, then the request has no authorization header', async () => {
    const { fetch, sent } = cassettes('chat-text-final-usage')
    expect(() => openAICompatible({ baseURL, fetch })).not.toThrow()
    const { provider } = setup({ fetch, headers: { 'x-tenant': 't1' } })
    const parts = await collect(provider.chat(modelId).stream(textRequest()))

    expect(sent).toHaveLength(1)
    expect(sent[0]?.headers.has('authorization')).toBe(false)
    expect(sent[0]?.headers.get('x-tenant')).toBe('t1')
    expect(textOf(parts)).toBe('Hello, world.')
  })

  it("FR-AU3: given headers: async () => ({ 'api-key': 'h' }) and no apiKey, a per-model apiKey override, and headers Authorization and content-type set by the caller in different cases, when model calls run, then the first carries api-key: h and no authorization, the override's key is used for its model only, the later source wins case-insensitively and content-type stays the adapter's", async () => {
    // A per-model key, for its model only.
    // One cassette per model call, behind the provider's single fetch.
    const replays = [1, 2, 3].map(() => cassettes('chat-text-final-usage'))
    let next = 0
    const fetch = (input: string | URL | Request, init?: RequestInit) => {
      const replay = replays[next++]
      if (replay === undefined) throw new Error('an unexpected model call was sent')
      return replay.fetch(input, init)
    }
    const application = setup({ apiKey: () => 'app', fetch }).provider
    const plain = application.chat(modelId)
    const overridden = application.chat(modelId, { apiKey: () => 'mine' })
    await collect(plain.stream(textRequest()))
    await collect(overridden.stream(textRequest()))
    await collect(plain.stream(textRequest()))
    expect(authorizationOf(replays.flatMap(({ sent }) => sent))).toEqual([
      'Bearer app',
      'Bearer mine',
      'Bearer app',
    ])

    // Another header scheme, resolved per attempt.
    const scheme = cassettes('chat-text-final-usage')
    const { provider: keyed } = setup({
      fetch: scheme.fetch,
      headers: async () => ({ 'api-key': 'h' }),
    })
    await collect(keyed.chat(modelId).stream(textRequest()))
    expect(scheme.sent[0]?.headers.get('api-key')).toBe('h')
    expect(scheme.sent[0]?.headers.has('authorization')).toBe(false)

    // Precedence: provider apiKey, provider headers, model apiKey, model headers; later wins.
    const ladder = [
      [{}, 'Token provider'],
      [{ apiKey: () => 'model' }, 'Bearer model'],
      [{ apiKey: () => 'model', headers: { AUTHORIZATION: 'Token model' } }, 'Token model'],
    ] as const
    for (const [overrides, expected] of ladder) {
      const { fetch, sent } = cassettes('chat-text-final-usage')
      const { provider } = setup({
        apiKey: () => 'provider',
        headers: () => ({ Authorization: 'Token provider', 'Content-Type': 'text/plain' }),
        fetch,
      })
      await collect(provider.chat(modelId, overrides).stream(textRequest()))
      expect(authorizationOf(sent)).toEqual([expected])
      expect(sent[0]?.headers.get('content-type')).toBe('application/json')
    }
  })

  it('FR-AU4: given an apiKey that throws, rejects or returns an empty string, with maxRetries 2, and an abort while an async apiKey is pending, when a run starts, then there are 0 fetches and 0 sleeps, the run ends with run.error carrying code credentials_unavailable and no usage charged, and the abort ends the run with aborted at once', async () => {
    const failing: readonly Resolvable<string>[] = [
      () => {
        throw new Error('vault sealed')
      },
      async () => {
        throw new Error('token endpoint down')
      },
      () => '',
    ]
    for (const apiKey of failing) {
      const { fetch, sent } = cassettes('chat-text-final-usage')
      const { provider, sleeps } = setup({ apiKey, fetch, maxRetries: 2 })
      const model = provider.chat(modelId)
      const agent = defineAgent({
        name: 'a',
        model,
        budget: { maxSteps: 2, maxCost: { amount: 1, currency: 'EUR' } },
        prices: { [model.id]: { currency: 'EUR', inputPerMillion: 1, outputPerMillion: 1 } },
      })
      const run = agent.run('Say hello.')
      const events = await collect(run)
      const result = await run.result

      expect(sent).toHaveLength(0)
      expect(sleeps).toEqual([])
      expect(events.at(-1)).toMatchObject({
        type: 'run.error',
        error: { code: 'credentials_unavailable' },
      })
      expect(events.filter((event) => event.type === 'usage')).toEqual([])
      expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    }

    // The provider says so directly: an error part with a non-retryable error, never sent.
    const { provider } = setup({ apiKey: () => '' })
    const [part] = await collect(provider.chat(modelId).stream(textRequest()))
    expect(part).toMatchObject({ type: 'error', requestSent: false })
    const error = part?.type === 'error' ? part.error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ code: 'credentials_unavailable', retryable: false })

    // An abort while the key is being fetched ends the model call and the run at once.
    const controller = new AbortController()
    const reason = new Error('user left')
    const seen: AbortSignal[] = []
    const pending = cassettes('chat-text-final-usage')
    const waiting = setup({
      apiKey: ({ signal }) => {
        seen.push(signal)
        setTimeout(() => controller.abort(reason), 0)
        return new Promise<string>(() => {})
      },
      fetch: pending.fetch,
    }).provider
    await expect(
      collect(waiting.chat(modelId).stream(textRequest(controller.signal))),
    ).rejects.toBe(reason)
    expect(seen).toEqual([controller.signal])

    const stop = new AbortController()
    const agent = defineAgent({
      name: 'a',
      model: setup({
        apiKey: () => {
          setTimeout(() => stop.abort(), 0)
          return new Promise<string>(() => {})
        },
        fetch: pending.fetch,
      }).provider.chat(modelId),
      budget: { maxSteps: 2 },
    })
    const result = await agent.run('Say hello.', { signal: stop.signal }).result
    expect(result.stopReason).toBe('aborted')
    expect(pending.sent).toHaveLength(0)
  })

  it('FR-AU5: given one agent and two concurrent runs with per-run models keyed by two sentinels, when both finish and one is interrupted and resumed with a third key, then each request carries its own key, no sentinel appears in any event, RunResult or serialized state, and a per-run model with another id throws LugosConfigError', async () => {
    const sentinels = ['sentinel-alpha-key', 'sentinel-beta-key', 'sentinel-gamma-key'] as const
    const [alpha, beta, gamma] = sentinels
    const { fetch, sent } = cassettes('auth-per-run')
    const { provider } = setup({ apiKey: () => 'application-key', fetch })
    const send: Tool = {
      name: 'send',
      description: 'Sends a message.',
      inputSchema: { type: 'object' },
      effect: 'external',
      needsApproval: true,
      execute: () => 'sent',
    }
    const agent = defineAgent({
      name: 'mailer',
      model: provider.chat(modelId),
      tools: [send],
      budget: { maxSteps: 3 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const personal = (key: string) => provider.chat(modelId, { apiKey: () => key })

    const plain = agent.run('Say hello.', { model: personal(alpha) })
    const mail = agent.run('Send it.', { model: personal(beta) })
    const [plainEvents, mailEvents] = await Promise.all([collect(plain), collect(mail)])
    const [plainResult, paused] = await Promise.all([plain.result, mail.result])
    expect(plainResult).toMatchObject({ stopReason: 'end', output: 'Hello, world.' })
    if (paused.state === undefined) throw new Error('the run was not interrupted')

    const state: SerializedRunState = JSON.parse(JSON.stringify(paused.state))
    const approvals = Object.fromEntries(
      state.approvals.map((request) => [request.requestId, { answer: 'approved' as const }]),
    )
    const resumed = agent.run(undefined, { resume: state, approvals, model: personal(gamma) })
    const resumedEvents = await collect(resumed)
    const resumedResult = await resumed.result
    expect(resumedResult).toMatchObject({ stopReason: 'end', output: 'Sent.' })

    // Requests told apart by their body: the plain run, the mail run before and after resume.
    const keyOf = (has: string, hasNot = '\u0000') =>
      sent
        .filter(({ body }) => body.includes(has) && !body.includes(hasNot))
        .map(({ headers }) => headers.get('authorization'))
    expect(sent).toHaveLength(3)
    expect(keyOf('Say hello.')).toEqual([`Bearer ${alpha}`])
    expect(keyOf('Send it.', '"role":"tool"')).toEqual([`Bearer ${beta}`])
    expect(keyOf('"role":"tool"')).toEqual([`Bearer ${gamma}`])

    const serialized = JSON.stringify([
      plainEvents,
      mailEvents,
      resumedEvents,
      plainResult,
      paused,
      resumedResult,
      state,
    ])
    for (const sentinel of sentinels) expect(serialized).not.toContain(sentinel)

    const other = openAICompatible({ baseURL, apiKey: () => gamma, name: 'other' }).chat(modelId)
    expect(() => agent.run('Say hello.', { model: other })).toThrow(LugosConfigError)
  })
})
