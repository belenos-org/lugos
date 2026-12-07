// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES16 to FR-RES18 and FR-RES32 (plan.md, M12; ADR 0015, section 7): cachedModel stores only
// complete replies, replays them with zero usage, and degrades to the port when its cache fails.
import { createHash } from 'node:crypto'
import {
  type AgentEvent,
  defineAgent,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { cachedModel, type ModelCache } from '../../src/index.ts'

type Behaviour = (request: ModelRequest) => AsyncIterable<ModelStreamPart>

/** A port that counts its model calls and answers each with `behaviour`. */
function counting(behaviour: Behaviour, id = 'host:model') {
  const port = {
    id,
    calls: 0,
    stream(request: ModelRequest) {
      port.calls++
      return behaviour(request)
    },
  }
  return port
}

function parts(...list: readonly ModelStreamPart[]): Behaviour {
  return async function* (request) {
    for (const part of list) {
      request.signal.throwIfAborted()
      yield part
    }
  }
}

/** A cache over a Map that records every key read and every write. */
function memoryCache() {
  const entries = new Map<string, readonly ModelStreamPart[]>()
  const reads: string[] = []
  const writes: { key: string; parts: readonly ModelStreamPart[] }[] = []
  const cache: ModelCache = {
    async get(key) {
      reads.push(key)
      return entries.get(key)
    },
    async set(key, parts) {
      writes.push({ key, parts })
      entries.set(key, parts)
    },
  }
  return { cache, entries, reads, writes }
}

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    tools: [],
    toolChoice: 'auto',
    responseFormat: { type: 'text' },
    temperature: 0,
    signal: new AbortController().signal,
    ...overrides,
  }
}

async function collect(port: ModelPort, req: ModelRequest = request()) {
  const out: ModelStreamPart[] = []
  for await (const part of port.stream(req)) out.push(part)
  return out
}

/** Lets the started but not awaited `set` and `onError` calls run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The rejections nobody handles while `run` runs and its started calls settle. */
async function unhandledDuring(run: () => Promise<unknown>): Promise<unknown[]> {
  const unhandled: unknown[] = []
  const listener = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', listener)
  try {
    await run()
    await settle()
    await settle()
  } finally {
    process.off('unhandledRejection', listener)
  }
  return unhandled
}

const stop = (usage = { inputTokens: 5, outputTokens: 3 }): ModelStreamPart => ({
  type: 'finish',
  finishReason: { unified: 'stop' },
  usage,
})
const reply: readonly ModelStreamPart[] = [
  { type: 'provider-data', source: 'host/model', data: { thinking: 'greet', signature: 's' } },
  { type: 'text-delta', delta: 'Hello' },
  stop(),
]
/** Provider data that is not JSON: a Date, as a buggy adapter could yield. */
const notJson = (): ModelStreamPart => ({
  type: 'provider-data',
  source: 'host/model',
  data: JSON.parse('0', () => new Date(0)),
})

describe('FR-RES16: cachedModel replays a stored reply', () => {
  it('FR-RES16: given cachedModel over a counting port and a memory cache, when two identical requests stream, then the port is called once, set once with its parts, and the second stream replays them with zero finish usage', async () => {
    const port = counting(parts(...reply))
    const { cache, writes } = memoryCache()
    const model = cachedModel(port, cache)

    const first = await collect(model)
    await settle()
    const second = await collect(model)

    expect(port.calls).toBe(1)
    expect(writes).toHaveLength(1)
    expect(writes[0]?.parts).toEqual(reply)
    expect(first).toEqual(reply)
    expect(second).toEqual([
      ...reply.slice(0, -1),
      {
        type: 'finish',
        finishReason: { unified: 'stop' },
        usage: { inputTokens: 0, outputTokens: 0 },
      },
    ])
    expect(model.id).toBe('host:model')
  })

  it('FR-RES16: given an agent run whose model call is a hit, when the run ends, then its usage event is zero and not estimated', async () => {
    const port = counting(parts({ type: 'text-delta', delta: 'Hello' }, stop()))
    const { cache } = memoryCache()
    const model = cachedModel(port, cache)
    const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })

    await agent.run('Hi').result
    await settle()
    const events: AgentEvent[] = []
    for await (const event of agent.run('Hi')) events.push(event)

    expect(port.calls).toBe(1)
    const usage = events.filter((event) => event.type === 'usage')
    expect(usage).toEqual([{ type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }])
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', output: 'Hello' })
  })
})

describe('FR-RES17: what cachedModel stores, and its keys', () => {
  const finish = (unified: 'length' | 'content-filter' | 'other' | 'error' | 'interrupted') =>
    parts({ type: 'text-delta', delta: 'Hel' }, { type: 'finish', finishReason: { unified } })
  const abortedMidStream: Behaviour = async function* (req) {
    yield { type: 'text-delta', delta: 'Hel' }
    req.signal.throwIfAborted()
    yield stop()
  }
  const cases: readonly [string, Behaviour, AbortController?][] = [
    ['finish length', finish('length')],
    ['finish content-filter', finish('content-filter')],
    ['finish other', finish('other')],
    ['an error part', parts({ type: 'text-delta', delta: 'Hel' }, { type: 'error', error: 'x' })],
    [
      'a throw',
      async function* () {
        yield { type: 'text-delta', delta: 'Hel' }
        throw new Error('connection reset')
      },
    ],
    ['an abort mid-stream', abortedMidStream, new AbortController()],
    ['no finish', parts({ type: 'text-delta', delta: 'Hel' })],
    ['finish error', finish('error')],
    ['finish interrupted', finish('interrupted')],
    ['a stop reply with provider data that is not JSON', parts(notJson(), stop())],
  ]

  it('FR-RES17: given replies ending with finish length, content-filter, other, an error part, a throw, an abort mid-stream, no finish, finish error, finish interrupted, and a stop reply with non-JSON provider data, when each streams through cachedModel, then set is never called', async () => {
    expect(cases).toHaveLength(10)
    for (const [name, behaviour, controller] of cases) {
      const { cache, writes } = memoryCache()
      const model = cachedModel(counting(behaviour), cache)
      const req = request(controller ? { signal: controller.signal } : {})
      try {
        for await (const part of model.stream(req)) {
          if (part.type === 'text-delta') controller?.abort()
        }
      } catch {
        // a throw or an abort rejects the stream: what matters is that nothing is stored
      }
      await settle()
      expect({ name, writes }).toEqual({ name, writes: [] })
    }
  })

  it('FR-RES17: given a port that breaks the protocol by yielding a part after its finish, when it streams through cachedModel, then every part is yielded and set is never called', async () => {
    const { cache, writes } = memoryCache()
    const late: ModelStreamPart = { type: 'text-delta', delta: 'late' }
    const model = cachedModel(counting(parts(...reply, late)), cache)
    expect(await collect(model)).toEqual([...reply, late])
    await settle()
    expect(writes).toEqual([])
  })

  it('FR-RES17: given requests that differ only in temperature, in one message or in one tool, when each streams, then each gets its own default key', async () => {
    const { cache, reads } = memoryCache()
    const model = cachedModel(counting(parts(...reply)), cache)
    const tool = { name: 'lookup', description: 'Look up an order.', inputSchema: {} }
    const variants = [
      request(),
      request({ temperature: 0.7 }),
      request({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] }),
      request({ tools: [tool] }),
    ]
    for (const variant of variants) await collect(model, variant).catch(() => {})
    expect(reads).toHaveLength(4)
    expect(new Set(reads).size).toBe(4)
  })

  it('FR-RES17: given the default key, when a request streams, then the key is the SHA-256 hex digest of JSON.stringify([port.id, request without signal])', async () => {
    const { cache, reads } = memoryCache()
    const model = cachedModel(counting(parts(...reply), 'host:large'), cache)
    const req = request({ maxOutputTokens: 64 })
    await collect(model, req)
    const { signal: _signal, ...withoutSignal } = req
    const expected = createHash('sha256')
      .update(JSON.stringify(['host:large', withoutSignal]))
      .digest('hex')
    expect(reads).toEqual([expected])
  })

  it('FR-RES17: given a caller key, when a request streams, then the key is used verbatim', async () => {
    const { cache, reads, writes } = memoryCache()
    const model = cachedModel(counting(parts(...reply)), cache, { key: () => 'tenant-a/hello' })
    await collect(model)
    await settle()
    expect(reads).toEqual(['tenant-a/hello'])
    expect(writes.map((write) => write.key)).toEqual(['tenant-a/hello'])
  })
})

describe('FR-RES18: cachedModel aborts, and degrades when its cache fails', () => {
  it('FR-RES18: given a cache hit with a signal aborted before the model call, when it streams, then it rejects with signal.reason and yields no part', async () => {
    const port = counting(parts(...reply))
    const { cache } = memoryCache()
    const model = cachedModel(port, cache)
    await collect(model)
    await settle()

    const controller = new AbortController()
    controller.abort(new Error('user left'))
    const seen: ModelStreamPart[] = []
    const run = async () => {
      for await (const part of model.stream(request({ signal: controller.signal }))) seen.push(part)
    }
    await expect(run()).rejects.toBe(controller.signal.reason)
    expect(seen).toEqual([])
    expect(port.calls).toBe(1)
  })

  it('FR-RES18: given a cache whose get rejects, when a request streams, then it is a miss: the port streams and onError receives the error', async () => {
    const failure = new Error('store down')
    const errors: unknown[] = []
    const port = counting(parts(...reply))
    const cache: ModelCache = {
      get: () => Promise.reject(failure),
      set: async () => {},
    }
    const model = cachedModel(port, cache, { onError: (error) => errors.push(error) })
    expect(await collect(model)).toEqual(reply)
    expect(port.calls).toBe(1)
    expect(errors).toEqual([failure])
  })

  it('FR-RES18: given a cache whose set rejects, when a request streams, then every part is delivered and onError receives the error', async () => {
    const failure = new Error('store full')
    const errors: unknown[] = []
    const cache: ModelCache = {
      get: async () => undefined,
      set: () => Promise.reject(failure),
    }
    const model = cachedModel(counting(parts(...reply)), cache, {
      onError: (error) => errors.push(error),
    })
    expect(await collect(model)).toEqual(reply)
    await settle()
    expect(errors).toEqual([failure])
  })

  it('FR-RES18: given a cache whose set rejects and an onError that throws, when a request streams, then every part is delivered and no rejection is left unhandled', async () => {
    const cache: ModelCache = {
      get: async () => undefined,
      set: () => Promise.reject(new Error('store full')),
    }
    const model = cachedModel(counting(parts(...reply)), cache, {
      onError: () => {
        throw new Error('the reporter failed')
      },
    })
    let delivered: readonly ModelStreamPart[] = []
    const unhandled = await unhandledDuring(async () => {
      delivered = await collect(model)
    })
    expect(delivered).toEqual(reply)
    expect(unhandled).toEqual([])
  })

  it('FR-RES18: given a cache whose set never settles, when a request streams, then every part, finish included, is yielded and the stream ends', async () => {
    let started = 0
    const cache: ModelCache = {
      get: async () => undefined,
      set: () => {
        started++
        return new Promise(() => {})
      },
    }
    const model = cachedModel(counting(parts(...reply)), cache)
    expect(await collect(model)).toEqual(reply)
    expect(started).toBe(1)
  })

  it('FR-RES18: given stored entries with no finish, with two finish parts, with a finish length, with non-JSON provider data, and one that is not an array, when each is read, then each is a miss: the port streams and onError receives one error naming the key', async () => {
    const entries: readonly (readonly ModelStreamPart[])[] = [
      [{ type: 'text-delta', delta: 'Hel' }],
      [{ type: 'text-delta', delta: 'Hello' }, stop(), stop()],
      [
        { type: 'text-delta', delta: 'Hel' },
        { type: 'finish', finishReason: { unified: 'length' } },
      ],
      [notJson(), { type: 'text-delta', delta: 'Hello' }, stop()],
      JSON.parse('{"parts":"not an array"}'),
    ]
    for (const entry of entries) {
      const errors: unknown[] = []
      const port = counting(parts(...reply))
      const cache: ModelCache = { get: async () => entry, set: async () => {} }
      const model = cachedModel(port, cache, {
        key: () => 'entry-key-7',
        onError: (error) => errors.push(error),
      })
      expect(await collect(model)).toEqual(reply)
      expect(port.calls).toBe(1)
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain('entry-key-7')
    }
  })
})

describe('FR-RES32: the default key and the output budget', () => {
  const lookup: Tool = {
    name: 'lookup',
    description: 'Look up an order.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: async () => 'shipped',
  }
  /** Answers with a tool call when the last message is the user's, and the answer otherwise. */
  const answerByRequest = () =>
    counting(async function* (req) {
      if (req.messages.at(-1)?.role === 'user') {
        yield { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' }
        yield {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 20, outputTokens: 10 },
        }
        return
      }
      yield { type: 'text-delta', delta: 'Your order has shipped.' }
      yield stop({ inputTokens: 30, outputTokens: 6 })
    })

  async function twoRuns(key?: (request: ModelRequest) => string) {
    const port = answerByRequest()
    const { cache } = memoryCache()
    const model = cachedModel(port, cache, key ? { key } : {})
    const agent = defineAgent({
      name: 'support',
      model,
      tools: [lookup],
      budget: { maxSteps: 3, maxOutputTokens: 100 },
    })
    const first = await agent.run('Where is my order?').result
    await settle()
    const second = await agent.run('Where is my order?').result
    await settle()
    expect(first.output).toBe('Your order has shipped.')
    expect(second.output).toBe('Your order has shipped.')
    return port.calls
  }

  it('FR-RES32: given an agent with budget maxOutputTokens 100 over cachedModel with the default key, when the run is made twice, then the port is called 3 times: the hit charges zero, so the second request carries 100 and misses', async () => {
    expect(await twoRuns()).toBe(3)
  })

  it('FR-RES32: given the same agent with a caller key that omits maxOutputTokens, when the run is made twice, then the port is called 2 times: both steps of the second run hit', async () => {
    const key = ({ signal: _signal, maxOutputTokens: _max, ...rest }: ModelRequest) =>
      JSON.stringify(rest)
    expect(await twoRuns(key)).toBe(2)
  })
})
