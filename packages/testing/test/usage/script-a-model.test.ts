// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: script the model of an agent with fakeModel, and check what each model call was sent.
// The testing guide runs a whole agent test with it (docs/guides/testing.md, "A complete
// program") and a run that needs more model calls than scripted ("Failure cases"); this page
// shows the port itself: turns in order, the recorded requests, the error past the script,
// provider data in the history, and abort.
import {
  defineAgent,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type ProviderDataPart,
} from '@lugos/core'
import { type FakeModel, fakeModel, fixedClock, sequentialIds, type Turn } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A model call as an agent sends it: the user's text, no tools, plain text out. */
const request = (text: string, signal = new AbortController().signal): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

const collect = async (stream: AsyncIterable<ModelStreamPart>) => {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('script a model with fakeModel', () => {
  it('FR-K1: given fakeModel(script), fixedClock and sequentialIds, when they are used past the script, then scripted turns, times and ids are deterministic and the extra model call throws', async () => {
    const first: Turn = [
      { type: 'text-delta', delta: 'hello' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { outputTokens: 1 } },
    ]
    // A turn is given as is, even an incomplete tool-call input: fakeModel never repairs it.
    const second: Turn = [
      { type: 'tool-call', callId: 'c1', name: 'search', input: '{"q":' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const model = fakeModel([first, second])
    const clock = fixedClock(1_000, 250)
    const ids = sequentialIds('run-')

    const one = request('one')
    expect(await collect(model.stream(one))).toEqual(first)
    expect(await collect(model.stream(request('two')))).toEqual(second)
    // The model call past the script throws at once, naming the model call and the script's length.
    expect(() => model.stream(request('three'))).toThrow(
      'fakeModel: model call 3 has no scripted turn (the script has 2)',
    )
    // Every request is kept, the very object received, in order, the failed one included.
    expect(model.requests[0]).toBe(one)
    expect(model.requests.map((sent) => sent.messages)).toEqual(
      ['one', 'two', 'three'].map((text) => request(text).messages),
    )
    expect([clock.now(), clock.now(), clock.now()]).toEqual([1_000, 1_250, 1_500])
    expect([ids.next(), ids.next(), ids.next()]).toEqual(['run-1', 'run-2', 'run-3'])
  })

  it('given a first turn that thinks before its tool call, when an agent runs the script, then the next model call carries the provider-data part first in the assistant message', async () => {
    const thinking: ProviderDataPart = { type: 'provider-data', source: 'f/p', data: { sig: 'x' } }
    const model = fakeModel([
      [
        thinking,
        { type: 'text-delta', delta: 'Looking.' },
        { type: 'tool-call', callId: 'c1', name: 'look', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Done.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [
        {
          name: 'look',
          description: 'Looks.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => 'seen',
        },
      ],
      budget: { maxSteps: 2 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })

    expect(await agent.run('Look.').result).toMatchObject({ stopReason: 'end', output: 'Done.' })
    expect(model.requests).toHaveLength(2)
    expect(model.requests[1]?.messages[1]).toEqual({
      role: 'assistant',
      content: [
        thinking,
        { type: 'text', text: 'Looking.' },
        { type: 'tool-call', callId: 'c1', name: 'look', input: '{}' },
      ],
    })
  })

  it('given a model call whose signal is aborted, before it or while it streams, when the stream is iterated, then it rejects with the signal reason itself and yields nothing more', async () => {
    const turn: Turn = [
      { type: 'text-delta', delta: 'a' },
      { type: 'text-delta', delta: 'b' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ]
    const before = new AbortController()
    before.abort()
    await expect(collect(fakeModel([turn]).stream(request('hi', before.signal)))).rejects.toBe(
      before.signal.reason,
    )

    const during = new AbortController()
    const reason = new Error('the user left')
    const seen: ModelStreamPart[] = []
    const iterate = async () => {
      for await (const part of fakeModel([turn]).stream(request('hi', during.signal))) {
        seen.push(part)
        during.abort(reason)
      }
    }
    await expect(iterate()).rejects.toBe(reason)
    expect(seen).toEqual([turn[0]])
  })

  it('given fakeModel without an id, when it is created, then it is a ModelPort with the id fake:model, whose recorded requests the test cannot change', () => {
    const model = fakeModel([])
    expect(model.id).toBe('fake:model')
    expect(fakeModel([], { id: 'acme:small' }).id).toBe('acme:small')
    expect(model.requests).toEqual([])

    expectTypeOf(model).toEqualTypeOf<FakeModel>()
    expectTypeOf(model).toMatchTypeOf<ModelPort>()
    expectTypeOf<Turn>().toEqualTypeOf<readonly ModelStreamPart[]>()
    expectTypeOf(model.requests).toEqualTypeOf<readonly ModelRequest[]>()
    const forge = () => {
      // @ts-expect-error: the recorded requests are read-only.
      model.requests.push(request('forged'))
    }
    expectTypeOf(forge).toBeFunction()
  })

  it('given an agent whose script is too short or whose turn has no finish part, when it runs, then the run ends with run.error: the fakeModel message, or the code model_incomplete', async () => {
    // A run that needs more model calls than scripted is a finding, not a flaky test.
    const short = defineAgent({ name: 'short', model: fakeModel([]), budget: { maxSteps: 2 } })
    const events: string[] = []
    const run = short.run('Hi')
    for await (const event of run) events.push(event.type)
    expect(events.at(-1)).toBe('run.error')
    expect((await run.result).error).toEqual({
      name: 'Error',
      message: 'fakeModel: model call 1 has no scripted turn (the script has 0)',
    })

    // fakeModel plays a faulty model on purpose: a reply without a finish part is incomplete.
    const faulty = defineAgent({
      name: 'faulty',
      model: fakeModel([[{ type: 'text-delta', delta: 'Half an ans' }]]),
      budget: { maxSteps: 2 },
    })
    expect((await faulty.run('Hi').result).error).toMatchObject({
      name: 'LugosError',
      code: 'model_incomplete',
    })
  })
})
