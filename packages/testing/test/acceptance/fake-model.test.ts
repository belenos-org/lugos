// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-K1: scripted turns, fixed times and sequential ids are deterministic; an extra model call throws.
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { fakeModel, fixedClock, sequentialIds } from '../../src/index.ts'

const request = (text: string): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})

const collect = async (stream: AsyncIterable<ModelStreamPart>) => {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('fakeModel, fixedClock and sequentialIds', () => {
  it('FR-K1: given fakeModel(script), fixedClock and sequentialIds, when they are used past the script, then scripted turns, times and ids are deterministic and the extra model call throws', async () => {
    const first: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'hello' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { outputTokens: 1 } },
    ]
    const second: ModelStreamPart[] = [
      { type: 'tool-call', callId: 'c1', name: 'search', input: '{"q":' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const model = fakeModel([first, second])
    const clock = fixedClock(1_000, 250)
    const ids = sequentialIds('run-')

    expect(await collect(model.stream(request('one')))).toEqual(first)
    expect(await collect(model.stream(request('two')))).toEqual(second)
    expect(() => model.stream(request('three'))).toThrow(/no scripted turn/)
    expect(model.requests.map((r) => r.messages)).toEqual(
      ['one', 'two', 'three'].map((text) => request(text).messages),
    )
    expect([clock.now(), clock.now(), clock.now()]).toEqual([1_000, 1_250, 1_500])
    expect([ids.next(), ids.next(), ids.next()]).toEqual(['run-1', 'run-2', 'run-3'])
    expect([fixedClock(7).now(), fixedClock(7).now()]).toEqual([7, 7])
  })
})
