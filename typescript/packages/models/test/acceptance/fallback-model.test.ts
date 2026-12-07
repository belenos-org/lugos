// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES13 and FR-RES14 (plan.md, M12; ADR 0015, section 7): fallbackModel switches ports only
// before the first part, never on abort, and by default only on an error with retryable: true.
import {
  type AgentEvent,
  defineAgent,
  LugosConfigError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { fallbackModel } from '../../src/index.ts'

const retryable = Object.assign(new Error('overloaded'), { retryable: true })
const permanent = Object.assign(new Error('unauthorized'), { retryable: false, status: 401 })
const retryablePart: ModelStreamPart = { type: 'error', error: retryable, requestSent: true }
const permanentPart: ModelStreamPart = { type: 'error', error: permanent, requestSent: true }
const finish: ModelStreamPart = {
  type: 'finish',
  finishReason: { unified: 'stop' },
  usage: { inputTokens: 3, outputTokens: 2 },
}
const answer: readonly ModelStreamPart[] = [{ type: 'text-delta', delta: 'from b' }, finish]

type Behaviour = (request: ModelRequest) => AsyncIterable<ModelStreamPart>

/** A port that counts its model calls and answers each with `behaviour`. */
function counting(id: string, behaviour: Behaviour) {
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

function throwing(error: unknown): Behaviour {
  // biome-ignore lint/correctness/useYield: a stream that throws before its first part
  return async function* () {
    throw error
  }
}

function request(signal = new AbortController().signal): ModelRequest {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    tools: [],
    toolChoice: 'auto',
    responseFormat: { type: 'text' },
    signal,
  }
}

async function collect(port: ModelPort, req: ModelRequest = request()) {
  const out: ModelStreamPart[] = []
  try {
    for await (const part of port.stream(req)) out.push(part)
  } catch (error) {
    return { parts: out, error }
  }
  return { parts: out, error: undefined }
}

describe('FR-RES13: the fallback decision table', () => {
  it('FR-RES13: given row 1, a throws a retryable error before any part, when fallbackModel streams with the default predicate, then it yields b’s parts, deep-equal to b alone, and calls a once and b once', async () => {
    const a = counting('a:x', throwing(retryable))
    const b = counting('b:y', parts(...answer))
    const alone = await collect(counting('b:y', parts(...answer)))
    const got = await collect(fallbackModel([a, b]))
    expect(got).toEqual(alone)
    expect([a.calls, b.calls]).toEqual([1, 1])
  })

  it('FR-RES13: given row 2, a yields a retryable error part first, when fallbackModel streams with the default predicate, then it yields b’s parts and not a’s error part, and calls a once and b once', async () => {
    const a = counting('a:x', parts(retryablePart))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b]))).toEqual({ parts: answer, error: undefined })
    expect([a.calls, b.calls]).toEqual([1, 1])
  })

  it('FR-RES13: given row 3, a yields a permanent error part first (a 401), when fallbackModel streams with the default predicate, then it yields a’s error part and nothing more, and never calls b', async () => {
    const a = counting('a:x', parts(permanentPart))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b]))).toEqual({
      parts: [permanentPart],
      error: undefined,
    })
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 4, a throws a plain Error with no retryable, when fallbackModel streams with the default predicate, then it rejects with that error and never calls b', async () => {
    const plain = new Error('bad request')
    const a = counting('a:x', throwing(plain))
    const b = counting('b:y', parts(...answer))
    const got = await collect(fallbackModel([a, b]))
    expect(got.error).toBe(plain)
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 5, a yields a text-delta then a retryable error part, when fallbackModel streams with the default predicate, then it yields both parts as a yielded them and never calls b', async () => {
    const delta: ModelStreamPart = { type: 'text-delta', delta: 'Hel' }
    const a = counting('a:x', parts(delta, retryablePart))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b]))).toEqual({
      parts: [delta, retryablePart],
      error: undefined,
    })
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 6, a yields provider-data then a retryable error part, when fallbackModel streams with the default predicate, then it yields both parts as a yielded them and never calls b', async () => {
    const data: ModelStreamPart = { type: 'provider-data', source: 'a', data: { id: 'r1' } }
    const a = counting('a:x', parts(data, retryablePart))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b]))).toEqual({
      parts: [data, retryablePart],
      error: undefined,
    })
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 7, the signal is aborted while a waits, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b', async () => {
    const controller = new AbortController()
    const a = counting('a:x', async function* (req) {
      controller.abort()
      // A port that does not honour its signal fails with its own error after the abort.
      yield* throwing(retryable)(req)
    })
    const b = counting('b:y', parts(...answer))
    const got = await collect(fallbackModel([a, b]), request(controller.signal))
    expect(got.error).toBe(controller.signal.reason)
    expect(got.parts).toEqual([])
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 8, a throws signal.reason after an abort and the reason has retryable: true, when fallbackModel streams with the default predicate, then it rejects with signal.reason and never calls b', async () => {
    const controller = new AbortController()
    const reason = Object.assign(new Error('stopped'), { retryable: true })
    const a = counting('a:x', async function* (req) {
      controller.abort(reason)
      yield* parts(...answer)(req)
    })
    const b = counting('b:y', parts(...answer))
    const got = await collect(fallbackModel([a, b]), request(controller.signal))
    expect(got.error).toBe(reason)
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 9, a and then b yield a retryable error part first, when fallbackModel streams with the default predicate, then it yields b’s error part in b’s form and calls a once and b once', async () => {
    const bPart: ModelStreamPart = { type: 'error', error: retryable, requestSent: false }
    const a = counting('a:x', parts(retryablePart))
    const b = counting('b:y', parts(bPart))
    const got = await collect(fallbackModel([a, b]))
    expect(got).toEqual({ parts: [bPart], error: undefined })
    expect(got.parts[0]).toBe(bPart)
    expect([a.calls, b.calls]).toEqual([1, 1])
  })

  it('FR-RES13: given row 10, a yields a retryable error part first and b throws a retryable error, when fallbackModel streams with the default predicate, then it rejects with b’s error and calls a once and b once', async () => {
    const bError = Object.assign(new Error('b overloaded'), { retryable: true })
    const a = counting('a:x', parts(retryablePart))
    const b = counting('b:y', throwing(bError))
    const got = await collect(fallbackModel([a, b]))
    expect(got).toEqual({ parts: [], error: bError })
    expect(got.error).toBe(bError)
    expect([a.calls, b.calls]).toEqual([1, 1])
  })

  it('FR-RES13: given row 11, a yields a permanent error part first, when fallbackModel streams with the predicate () => true, then it yields b’s parts and calls a once and b once', async () => {
    const a = counting('a:x', parts(permanentPart))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b], { shouldFallBack: () => true }))).toEqual({
      parts: answer,
      error: undefined,
    })
    expect([a.calls, b.calls]).toEqual([1, 1])
  })

  it('FR-RES13: given row 12, a yields a retryable error part first, when fallbackModel streams with the predicate () => false, then it yields a’s error part and never calls b', async () => {
    const a = counting('a:x', parts(retryablePart))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b], { shouldFallBack: () => false }))).toEqual({
      parts: [retryablePart],
      error: undefined,
    })
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 13, a yields a finish content-filter with no other part, when fallbackModel streams with the predicate () => true, then it yields a’s finish, since a finish is never a reason to fall back, and never calls b', async () => {
    const refusal: ModelStreamPart = {
      type: 'finish',
      finishReason: { unified: 'content-filter', raw: 'refusal' },
    }
    const a = counting('a:x', parts(refusal))
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b], { shouldFallBack: () => true }))).toEqual({
      parts: [refusal],
      error: undefined,
    })
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 14, a yields a retryable error part first and the signal is aborted inside onFallBack, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b', async () => {
    const controller = new AbortController()
    const a = counting('a:x', parts(retryablePart))
    const b = counting('b:y', parts(...answer))
    const port = fallbackModel([a, b], { onFallBack: () => controller.abort() })
    const got = await collect(port, request(controller.signal))
    expect(got).toEqual({ parts: [], error: controller.signal.reason })
    expect(got.error).toBe(controller.signal.reason)
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given a signal aborted before the model call and a that ignores it and yields a retryable error part first, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b', async () => {
    const controller = new AbortController()
    controller.abort(new Error('user left'))
    const a = counting('a:x', async function* () {
      yield retryablePart
    })
    const b = counting('b:y', parts(...answer))
    const got = await collect(fallbackModel([a, b]), request(controller.signal))
    expect(got).toEqual({ parts: [], error: controller.signal.reason })
    expect(got.error).toBe(controller.signal.reason)
    expect([a.calls, b.calls]).toEqual([1, 0])
  })

  it('FR-RES13: given row 15, a completes with zero parts, when fallbackModel streams with the default predicate, then the empty stream passes through unchanged, b is never called, and an agent reports the missing finish', async () => {
    const a = counting('a:x', parts())
    const b = counting('b:y', parts(...answer))
    expect(await collect(fallbackModel([a, b]))).toEqual({ parts: [], error: undefined })
    expect([a.calls, b.calls]).toEqual([1, 0])

    const agent = defineAgent({
      name: 'empty',
      model: fallbackModel([a, b]),
      budget: { maxSteps: 1 },
    })
    const result = await agent.run('Hi').result
    expect(result.error).toMatchObject({ code: 'model_incomplete' })
    expect([a.calls, b.calls]).toEqual([2, 0])
  })
})

describe('FR-RES14: construction, id, onFallBack and concurrent streams', () => {
  it('FR-RES14: given an empty list, when fallbackModel is built, then it throws LugosConfigError', () => {
    expect(() => fallbackModel([])).toThrow(LugosConfigError)
  })

  it('FR-RES14: given two ports a:x and b:y, when fallbackModel is built and an agent runs on it, then its id is a:x and run.started.model is a:x', async () => {
    const a = counting('a:x', parts(retryablePart))
    const b = counting('b:y', parts(...answer))
    const model = fallbackModel([a, b])
    expect(model.id).toBe('a:x')
    const events: AgentEvent[] = []
    for await (const event of defineAgent({ name: 'support', model, budget: { maxSteps: 1 } }).run(
      'Hi',
    )) {
      events.push(event)
    }
    expect(events.find((event) => event.type === 'run.started')).toMatchObject({ model: 'a:x' })
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
  })

  it('FR-RES14: given three ports and an onFallBack, when the first two fail, then onFallBack receives the error and the failing port once per switch', async () => {
    const a = counting('a:x', throwing(retryable))
    const b = counting('b:y', parts(retryablePart))
    const c = counting('c:z', parts(...answer))
    const switches: [unknown, ModelPort][] = []
    const port = fallbackModel([a, b, c], {
      onFallBack: (error, failed) => switches.push([error, failed]),
    })
    expect((await collect(port)).parts).toEqual(answer)
    expect(switches).toEqual([
      [retryable, a],
      [retryable, b],
    ])
    expect(switches[0]?.[1]).toBe(a)
    expect(switches[1]?.[1]).toBe(b)
  })

  it('FR-RES14: given two concurrent streams through one fallbackModel whose first port fails only on its first model call, when both stream, then they decide apart: one falls back and one does not', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const a = counting('a:x', async function* () {
      const call = ++calls
      await held
      if (call === 1) yield retryablePart
      else yield* [{ type: 'text-delta', delta: 'from a' } as const, finish]
    })
    const b = counting('b:y', parts(...answer))
    const switches: ModelPort[] = []
    const port = fallbackModel([a, b], { onFallBack: (_error, failed) => switches.push(failed) })
    const first = collect(port)
    const second = collect(port)
    release()
    const [one, two] = await Promise.all([first, second])
    expect(one.parts[0]).toEqual({ type: 'text-delta', delta: 'from b' })
    expect(two.parts[0]).toEqual({ type: 'text-delta', delta: 'from a' })
    expect([a.calls, b.calls]).toEqual([2, 1])
    expect(switches).toEqual([a])
  })
})
