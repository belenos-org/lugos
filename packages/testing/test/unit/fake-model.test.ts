// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Unit tests of fakeModel (id, recorded requests, abort), fixedClock and sequentialIds.
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { fakeModel, fixedClock, sequentialIds } from '../../src/index.ts'

const request = (signal = new AbortController().signal): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})
const turn: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'a' },
  { type: 'text-delta', delta: 'b' },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

describe('fakeModel', () => {
  it('has the id fake:model unless one is given', () => {
    expect(fakeModel([]).id).toBe('fake:model')
    expect(fakeModel([], { id: 'acme:small' }).id).toBe('acme:small')
  })

  it('records each received request, the same object, in order', () => {
    const model = fakeModel([turn, turn])
    const [a, b] = [request(), request()]
    model.stream(a)
    model.stream(b)
    expect(model.requests).toHaveLength(2)
    expect(model.requests[0]).toBe(a)
    expect(model.requests[1]).toBe(b)
  })

  it('throws on a model call with no scripted turn, naming the call', () => {
    expect(() => fakeModel([]).stream(request())).toThrow(
      'fakeModel: model call 1 has no scripted turn',
    )
  })

  it('rejects with the unwrapped reason when the signal is aborted before the model call', async () => {
    const controller = new AbortController()
    controller.abort()
    const parts: ModelStreamPart[] = []
    const iterate = async () => {
      for await (const part of fakeModel([turn]).stream(request(controller.signal)))
        parts.push(part)
    }
    await expect(iterate()).rejects.toBe(controller.signal.reason)
    expect(parts).toEqual([])
  })

  it('stops with the abort reason, yielding nothing more, when aborted mid-stream', async () => {
    const controller = new AbortController()
    const reason = new Error('stop')
    const parts: ModelStreamPart[] = []
    const iterate = async () => {
      for await (const part of fakeModel([turn]).stream(request(controller.signal))) {
        parts.push(part)
        controller.abort(reason)
      }
    }
    await expect(iterate()).rejects.toBe(reason)
    expect(parts).toEqual([turn[0]])
  })
})

describe('fixedClock', () => {
  it('starts at start and advances by step on each call', () => {
    const clock = fixedClock(10, 5)
    expect([clock.now(), clock.now(), clock.now()]).toEqual([10, 15, 20])
  })

  it('stays at start without a step, and instances are independent', () => {
    const a = fixedClock(3)
    const b = fixedClock(100, 1)
    expect([a.now(), b.now(), a.now(), b.now()]).toEqual([3, 100, 3, 101])
  })
})

describe('sequentialIds', () => {
  it('numbers ids from 1 with the default prefix id-', () => {
    const ids = sequentialIds()
    expect([ids.next(), ids.next()]).toEqual(['id-1', 'id-2'])
  })

  it('uses the given prefix, and instances count independently', () => {
    const a = sequentialIds('msg_')
    const b = sequentialIds('run_')
    expect([a.next(), b.next(), a.next()]).toEqual(['msg_1', 'run_1', 'msg_2'])
  })
})
