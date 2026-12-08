// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES17 (plan.md, M12; ADR 0015, section 7): the keys cachedModel reads. The default key changes
// with each field of a model request, and stays the same for the same request; a caller key is
// called for each model call, so one request read for two tenants reads two keys.
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { cachedModel, type ModelCache } from '../../src/index.ts'

const reply: readonly ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Hello' },
  { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 5, outputTokens: 3 } },
]

/** A port that counts its model calls and answers each with `answer(call)`. */
function counting(answer: (call: number) => readonly ModelStreamPart[] = () => reply) {
  const port = {
    id: 'host:model',
    calls: 0,
    async *stream(_request: ModelRequest) {
      port.calls++
      yield* answer(port.calls)
    },
  }
  return port
}

/** A cache over a Map that records every key read. */
function memoryCache() {
  const entries = new Map<string, readonly ModelStreamPart[]>()
  const reads: string[] = []
  const cache: ModelCache = {
    async get(key) {
      reads.push(key)
      return entries.get(key)
    },
    async set(key, parts) {
      entries.set(key, parts)
    },
  }
  return { cache, reads }
}

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    tools: [],
    toolChoice: 'auto',
    responseFormat: { type: 'text' },
    signal: new AbortController().signal,
    ...overrides,
  }
}

async function collect(port: ModelPort, req: ModelRequest = request()) {
  const out: ModelStreamPart[] = []
  for await (const part of port.stream(req)) out.push(part)
  return out
}

/** Lets the started but not awaited `set` calls run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the keys cachedModel reads', () => {
  it('given a full request and variants that each change exactly one of its fields, when each streams through cachedModel with the default key, then each variant reads its own key, distinct from the base’s, and the base repeated reads the same key', async () => {
    const { cache, reads } = memoryCache()
    const model = cachedModel(counting(), cache)
    const tool = { name: 'lookup', description: 'Look up an order.', inputSchema: {} }
    const base = request({ tools: [tool], maxOutputTokens: 64, temperature: 0.5, seed: 7 })
    const { maxOutputTokens: _max, temperature: _temperature, seed: _seed, ...bare } = base
    const variants: Record<string, ModelRequest> = {
      messages: { ...base, messages: [{ role: 'user', content: [{ type: 'text', text: 'Hey' }] }] },
      tools: { ...base, tools: [{ ...tool, description: 'Look up a parcel.' }] },
      'a named toolChoice': { ...base, toolChoice: { type: 'tool', name: 'lookup' } },
      'toolChoice required': { ...base, toolChoice: 'required' },
      'a json responseFormat': {
        ...base,
        responseFormat: { type: 'json', schema: { type: 'object' } },
      },
      'maxOutputTokens 0': { ...base, maxOutputTokens: 0 },
      'no maxOutputTokens': { ...bare, temperature: 0.5, seed: 7 },
      'temperature 0': { ...base, temperature: 0 },
      'no temperature': { ...bare, maxOutputTokens: 64, seed: 7 },
      'seed 8': { ...base, seed: 8 },
      'no seed': { ...bare, maxOutputTokens: 64, temperature: 0.5 },
    }

    await collect(model, base)
    await settle()
    await collect(model, { ...base, signal: new AbortController().signal })
    const [first, again] = reads
    expect(again).toBe(first)
    const keys: Record<string, string | undefined> = {}
    for (const [name, variant] of Object.entries(variants)) {
      await collect(model, variant)
      keys[name] = reads.at(-1)
      expect({ name, same: keys[name] === first }).toEqual({ name, same: false })
    }
    expect(new Set(Object.values(keys)).size).toBe(Object.keys(variants).length)
  })

  it('given a caller key that names the current tenant, when the same request streams for acme, globex, acme, then globex, then the port is called after each 1, 2, 2 and 2 times, and acme and globex each replay their own reply', async () => {
    const port = counting((call) => [
      { type: 'text-delta', delta: `Reply ${call}` },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ])
    const { cache, reads } = memoryCache()
    let tenant = 'acme'
    const model = cachedModel(port, cache, { key: () => `${tenant}/hello` })

    const calls: number[] = []
    const replies: string[] = []
    for (const name of ['acme', 'globex', 'acme', 'globex']) {
      tenant = name
      const parts = await collect(model)
      await settle()
      calls.push(port.calls)
      replies.push(parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join(''))
    }

    expect(calls).toEqual([1, 2, 2, 2])
    expect(replies).toEqual(['Reply 1', 'Reply 2', 'Reply 1', 'Reply 2'])
    expect(reads).toEqual(['acme/hello', 'globex/hello', 'acme/hello', 'globex/hello'])
  })
})
