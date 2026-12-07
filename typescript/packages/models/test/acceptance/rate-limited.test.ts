// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES19 (plan.md, M12; ADR 0015, section 7): rateLimited waits for the caller's limiter before
// the port is called, releases its slot exactly once however the stream ends, and reports usage.
import { defineAgent, type ModelRequest, type ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type RateLimiter, rateLimited } from '../../src/index.ts'

type Behaviour = (request: ModelRequest) => AsyncIterable<ModelStreamPart>

function request(signal = new AbortController().signal): ModelRequest {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    tools: [],
    toolChoice: 'auto',
    responseFormat: { type: 'text' },
    signal,
  }
}

const finish: ModelStreamPart = {
  type: 'finish',
  finishReason: { unified: 'stop' },
  usage: { inputTokens: 7, outputTokens: 3 },
}

/** A port and a limiter that write every step, in order, to one log. */
function setup(behaviour: Behaviour) {
  const log: string[] = []
  const port = {
    id: 'host:model',
    calls: 0,
    stream(req: ModelRequest) {
      port.calls++
      log.push('port called')
      return behaviour(req)
    },
  }
  const limiter: RateLimiter = {
    async acquire() {
      log.push('acquire')
      await Promise.resolve()
      log.push('acquired')
      return () => log.push('release')
    },
    record(usage) {
      log.push(`record ${JSON.stringify(usage)}`)
    },
  }
  return { log, port, limiter, model: rateLimited(port, limiter) }
}

const releases = (log: readonly string[]) => log.filter((line) => line === 'release').length

describe('FR-RES19: rateLimited', () => {
  it('FR-RES19: given a model call that ends with a finish, when it streams, then acquire settles before the port is called, record receives the finish usage before the finish is yielded, and release is called once', async () => {
    const { log, model } = setup(async function* () {
      yield { type: 'text-delta', delta: 'Hello' }
      yield finish
    })
    for await (const part of model.stream(request())) log.push(`yielded ${part.type}`)
    expect(log).toEqual([
      'acquire',
      'acquired',
      'port called',
      'yielded text-delta',
      'record {"inputTokens":7,"outputTokens":3}',
      'yielded finish',
      'release',
    ])
    expect(model.id).toBe('host:model')
  })

  it('FR-RES19: given model calls that end with an error part, a throw, an abort and an early break, when each streams, then release is called exactly once in each', async () => {
    const errorPart = setup(async function* () {
      yield { type: 'error', error: new Error('overloaded') }
    })
    for await (const _ of errorPart.model.stream(request())) {
      // drain
    }
    expect(releases(errorPart.log)).toBe(1)

    const failure = new Error('connection reset')
    const thrown = setup(async function* () {
      yield { type: 'text-delta', delta: 'Hel' }
      throw failure
    })
    await expect(
      (async () => {
        for await (const _ of thrown.model.stream(request())) {
          // drain
        }
      })(),
    ).rejects.toBe(failure)
    expect(releases(thrown.log)).toBe(1)

    const controller = new AbortController()
    const aborted = setup(async function* (req) {
      yield { type: 'text-delta', delta: 'Hel' }
      req.signal.throwIfAborted()
      yield finish
    })
    const rejection = await (async () => {
      for await (const _ of aborted.model.stream(request(controller.signal))) controller.abort()
    })().catch((error: unknown) => error)
    expect(rejection).toBe(controller.signal.reason)
    expect(releases(aborted.log)).toBe(1)

    const broken = setup(async function* () {
      yield { type: 'text-delta', delta: 'Hel' }
      yield { type: 'text-delta', delta: 'lo' }
      yield finish
    })
    for await (const _ of broken.model.stream(request())) break
    expect(releases(broken.log)).toBe(1)
  })

  it('FR-RES19: given an inner port that never settles, consumed by an agent run whose signal is aborted, when it aborts, then release is called once on the abort event, before the inner port settles, and the run ends aborted', async () => {
    let portCalled: () => void = () => {}
    const called = new Promise<void>((resolve) => {
      portCalled = resolve
    })
    const { log, model } = setup(() => ({
      [Symbol.asyncIterator]: () => ({
        next: () => {
          portCalled()
          return new Promise<IteratorResult<ModelStreamPart>>(() => {})
        },
      }),
    }))
    const controller = new AbortController()
    const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })
    const result = agent.run('Hi', { signal: controller.signal }).result
    await called
    expect(releases(log)).toBe(0)
    controller.abort()
    expect(releases(log)).toBe(1)
    expect((await result).stopReason).toBe('aborted')
    expect(releases(log)).toBe(1)
  })

  it('FR-RES19: given a release that throws and an inner port still waiting, when the signal aborts, then release is called once, the abort raises nothing and no exception is left uncaught', async () => {
    const controller = new AbortController()
    let released = 0
    const port = {
      id: 'host:model',
      stream: async function* (req: ModelRequest): AsyncGenerator<ModelStreamPart> {
        await new Promise((resolve) => setTimeout(resolve, 20))
        req.signal.throwIfAborted()
        yield finish
      },
    }
    const model = rateLimited(port, {
      acquire: async () => () => {
        released++
        throw new Error('the limiter failed')
      },
    })
    const uncaught: unknown[] = []
    const listener = (error: unknown) => uncaught.push(error)
    process.on('uncaughtException', listener)
    try {
      const parts = model.stream(request(controller.signal))[Symbol.asyncIterator]()
      const next = parts.next().catch((error: unknown) => error)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(() => controller.abort(new Error('user left'))).not.toThrow()
      expect(released).toBe(1)
      expect(await next).toBe(controller.signal.reason)
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      process.off('uncaughtException', listener)
    }
    expect(uncaught).toEqual([])
    expect(released).toBe(1)
  })

  it('FR-RES19: given an acquire that rejects with signal.reason, when the model call streams, then the stream rejects with it and the port is never called', async () => {
    const controller = new AbortController()
    controller.abort(new Error('user left'))
    let calls = 0
    const port = {
      id: 'host:model',
      stream: async function* (): AsyncGenerator<ModelStreamPart> {
        calls++
        yield finish
      },
    }
    const model = rateLimited(port, {
      acquire: (_req, signal) => Promise.reject(signal.reason),
    })
    await expect(
      (async () => {
        for await (const _ of model.stream(request(controller.signal))) {
          // drain
        }
      })(),
    ).rejects.toBe(controller.signal.reason)
    expect(calls).toBe(0)
  })
})
