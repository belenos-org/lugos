// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES23 to FR-RES26 (plan.md, M12; ADR 0015, sections 2 and 8): the prompt source port, and
// cachedPromptSource, which keeps serving a prompt while its source is slow or down.
import { type Clock, LugosConfigError, LugosError } from '@lugos/core'
import { fixedClock, memoryPromptSource } from '@lugos/testing'
import { promptSourceContract } from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  cachedPromptSource,
  type Prompt,
  type PromptRef,
  type PromptSource,
} from '../../src/index.ts'

type Answer = (ref: PromptRef) => Prompt | Promise<Prompt>

/** A source that records each call, its reference and its options, and waits for `gate` if set. */
function counting(answer: Answer) {
  const calls: { ref: PromptRef; signal: AbortSignal | undefined }[] = []
  const state: { gate?: Promise<void> } = {}
  const source: PromptSource = {
    async get(ref, options) {
      calls.push({ ref, signal: options?.signal })
      await state.gate
      return answer(ref)
    },
  }
  return { source, calls, state }
}

/** A promise and the function that resolves it. */
function deferred() {
  let open = () => {}
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

/** A clock the test moves by hand. */
function manualClock() {
  const clock = { at: 0, now: () => clock.at }
  return clock
}

/** Lets started source calls and their storing settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The rejection of `promise`, or a failure when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => {
      throw new Error(`resolved with ${JSON.stringify(value)}`)
    },
    (error: unknown) => error,
  )
}

const prompt = (ref: PromptRef, version: string): Prompt => ({
  name: ref.name,
  version,
  text: `Sort the tickets (v${version}).`,
  ...(ref.label === undefined ? {} : { label: ref.label }),
})

const clock: Clock = fixedClock(0)
const bundled: Prompt = { name: 'triage', version: 'bundled-1', text: 'Sort the tickets.' }

describe('the prompt source port', () => {
  it('FR-RES23: given memoryPromptSource and promptSourceContract from @lugos/testing, typed structurally, when they meet PromptSource in a type test, then the shapes are mutually assignable and the contract accepts a PromptSource', () => {
    expectTypeOf(memoryPromptSource).returns.toExtend<PromptSource>()
    expectTypeOf<PromptSource>().toExtend<ReturnType<typeof memoryPromptSource>>()
    const make = (): PromptSource => memoryPromptSource([])
    expectTypeOf(make).toExtend<Parameters<typeof promptSourceContract>[0]>()
    expectTypeOf<PromptRef>().toExtend<Parameters<PromptSource['get']>[0]>()
    // @ts-expect-error a reference names a version or a label, never both
    const both: PromptRef = { name: 'triage', version: '1', label: 'production' }
    expect(both.name).toBe('triage')
  })
})

describe('cachedPromptSource', () => {
  it('FR-RES24: given cachedPromptSource over a counting source and a fixedClock, maxAgeMs 60000, when a version is fetched twice, the second time after the clock moved by 10⁹ ms, then the source is called once and both results are deep-equal', async () => {
    const { source, calls } = counting((ref) => prompt(ref, '3'))
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock: fixedClock(0, 1e9) })

    const first = await cached.get({ name: 'triage', version: '3' })
    const second = await cached.get({ name: 'triage', version: '3' })

    expect(calls).toHaveLength(1)
    expect(second).toEqual(first)
    expect(first).toEqual({ name: 'triage', version: '3', text: 'Sort the tickets (v3).' })
  })

  it('FR-RES25: given a label the counting source moves from version 1 to 2 after the first fetch, maxAgeMs 60000, when it is fetched at t = 0, 59,999, 60,000 and after the revalidation settles, then 5 concurrent fetches of a new label, then the versions are 1, 1 with no source call, 1 stale with one revalidation started, and 2; a stale fetch during the revalidation starts no second one; the concurrent fetches make one source call', async () => {
    let version = '1'
    const { source, calls, state } = counting((ref) => prompt(ref, version))
    const time = manualClock()
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock: time })
    const ref = { name: 'triage', label: 'production' }

    expect((await cached.get(ref)).version).toBe('1')
    expect(calls).toHaveLength(1)
    version = '2'

    time.at = 59_999
    expect((await cached.get(ref)).version).toBe('1')
    expect(calls).toHaveLength(1)

    time.at = 60_000
    const gate = deferred()
    state.gate = gate.promise
    expect(await cached.get(ref)).toEqual({
      name: 'triage',
      version: '1',
      text: 'Sort the tickets (v1).',
      label: 'production',
    })
    expect(calls).toHaveLength(2)
    expect((await cached.get(ref)).version).toBe('1')
    expect(calls).toHaveLength(2)
    gate.open()
    await settle()
    expect((await cached.get(ref)).version).toBe('2')
    expect(calls).toHaveLength(2)

    const concurrent = await Promise.all(
      [1, 2, 3, 4, 5].map(() => cached.get({ name: 'triage', label: 'staging' })),
    )
    expect(calls).toHaveLength(3)
    expect(concurrent.map((p) => p.version)).toEqual(['2', '2', '2', '2', '2'])
  })

  it('FR-RES26: given a bare name, when it is fetched within and past maxAgeMs, then it is cached for maxAgeMs like a label', async () => {
    const { source, calls } = counting((ref) => prompt(ref, '4'))
    const time = manualClock()
    const cached = cachedPromptSource(source, { maxAgeMs: 10, clock: time })
    await cached.get({ name: 'triage' })
    time.at = 9
    await cached.get({ name: 'triage' })
    expect(calls).toHaveLength(1)
    time.at = 10
    await cached.get({ name: 'triage' })
    expect(calls).toHaveLength(2)
  })

  it('FR-RES26: given a source that rejects with an Error, when a prompt is fetched twice, then each miss rejects with that error and the next fetch calls the source again', async () => {
    const outage = new Error('registry unreachable')
    const { source, calls } = counting(() => Promise.reject(outage))
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock })

    expect(await rejection(cached.get({ name: 'triage', version: '1' }))).toBe(outage)
    expect(await rejection(cached.get({ name: 'triage', version: '1' }))).toBe(outage)
    expect(calls).toHaveLength(2)
  })

  it('FR-RES26: given a source that rejects with a LugosError coded prompt_not_found and a fallback, when a missing prompt is fetched, then the rejection is never replaced and the fallback is not called', async () => {
    const missing = new LugosError('prompt_not_found', 'no prompt triage@9')
    const { source } = counting(() => Promise.reject(missing))
    const asked: PromptRef[] = []
    const cached = cachedPromptSource(source, {
      maxAgeMs: 60_000,
      clock,
      fallback: (ref) => {
        asked.push(ref)
        return bundled
      },
    })

    expect(await rejection(cached.get({ name: 'triage', version: '9' }))).toBe(missing)
    expect(asked).toEqual([])
  })

  it('FR-RES26: given a source that fails with an Error on a miss and a fallback, when a prompt is fetched, then the fallback prompt is returned unmodified with its own version, onError receives the failure, and it is not cached', async () => {
    const outage = new Error('registry unreachable')
    let down = true
    const { source, calls } = counting((ref) => (down ? Promise.reject(outage) : prompt(ref, '7')))
    const errors: unknown[] = []
    const cached = cachedPromptSource(source, {
      maxAgeMs: 60_000,
      clock,
      fallback: () => bundled,
      onError: (error) => errors.push(error),
    })

    expect(await cached.get({ name: 'triage', label: 'production' })).toBe(bundled)
    expect(errors).toEqual([outage])
    down = false
    expect((await cached.get({ name: 'triage', label: 'production' })).version).toBe('7')
    expect(calls).toHaveLength(2)
  })

  it('FR-RES26: given a cached label whose revalidation rejects, when it is fetched stale, then the stale entry is kept and onError is called once', async () => {
    const outage = new Error('registry unreachable')
    let down = false
    const { source, calls } = counting((ref) => (down ? Promise.reject(outage) : prompt(ref, '1')))
    const errors: unknown[] = []
    const time = manualClock()
    const cached = cachedPromptSource(source, {
      maxAgeMs: 1_000,
      clock: time,
      onError: (error) => errors.push(error),
    })
    const ref = { name: 'triage', label: 'production' }
    const fresh = await cached.get(ref)

    down = true
    time.at = 5_000
    expect(await cached.get(ref)).toEqual(fresh)
    await settle()
    expect(errors).toEqual([outage])
    expect(await cached.get(ref)).toEqual(fresh)
    expect(calls).toHaveLength(3)
  })

  it('FR-RES26: given a cached label whose revalidation rejects and an onError that throws, when it is fetched stale, then the stale entry is returned and no rejection is left unhandled', async () => {
    let down = false
    const { source } = counting((ref) =>
      down ? Promise.reject(new Error('registry unreachable')) : prompt(ref, '1'),
    )
    const time = manualClock()
    const cached = cachedPromptSource(source, {
      maxAgeMs: 1_000,
      clock: time,
      onError: () => {
        throw new Error('the reporter failed')
      },
    })
    const ref = { name: 'triage', label: 'production' }
    const fresh = await cached.get(ref)
    down = true
    time.at = 5_000
    const unhandled: unknown[] = []
    const listener = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', listener)
    try {
      expect(await cached.get(ref)).toEqual(fresh)
      await settle()
      await settle()
    } finally {
      process.off('unhandledRejection', listener)
    }
    expect(unhandled).toEqual([])
  })

  it('FR-RES26: given a reference with both version and label, or maxAgeMs -1, when it is fetched or built, then each fails with a LugosConfigError', async () => {
    const { source, calls } = counting((ref) => prompt(ref, '1'))
    const cached = cachedPromptSource(source, { maxAgeMs: 0, clock })
    const both = { name: 'triage', version: '1', label: 'production' }
    // @ts-expect-error a reference names a version or a label, never both
    expect(await rejection(cached.get(both))).toBeInstanceOf(LugosConfigError)
    expect(calls).toEqual([])
    for (const maxAgeMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => cachedPromptSource(source, { maxAgeMs, clock })).toThrow(LugosConfigError)
    }
  })

  it("FR-RES26: given two concurrent fetches of one label on a miss, the first's signal aborted while the source call runs, when they settle, then the first rejects with its signal.reason, the second resolves, the source is called once without a signal, and its result is cached", async () => {
    const { source, calls, state } = counting((ref) => prompt(ref, '1'))
    const gate = deferred()
    state.gate = gate.promise
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock })
    const ref = { name: 'triage', label: 'production' }
    const controller = new AbortController()
    const other = new AbortController()

    const first = cached.get(ref, { signal: controller.signal })
    const second = cached.get(ref, { signal: other.signal })
    controller.abort(new Error('user left'))
    gate.open()
    expect(await rejection(first)).toBe(controller.signal.reason)
    expect((await second).version).toBe('1')
    expect(calls).toEqual([{ ref, signal: undefined }])
    expect((await cached.get(ref)).version).toBe('1')
    expect(calls).toHaveLength(1)
  })

  it('FR-RES26: given an abandoned miss, when its source call settles, then its result is cached for the next fetch', async () => {
    const { source, calls, state } = counting((ref) => prompt(ref, '1'))
    const gate = deferred()
    state.gate = gate.promise
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock })
    const controller = new AbortController()
    const abandoned = cached.get({ name: 'triage', version: '1' }, { signal: controller.signal })
    controller.abort()
    gate.open()
    expect(await rejection(abandoned)).toBe(controller.signal.reason)
    await settle()
    expect((await cached.get({ name: 'triage', version: '1' })).version).toBe('1')
    expect(calls).toHaveLength(1)
  })

  it('FR-RES26: given a fallback and a failing source, when a miss is fetched with an aborted signal, before or during the source call, then it rejects with signal.reason and the fallback is not called', async () => {
    const { source, state } = counting(() => Promise.reject(new Error('registry unreachable')))
    const asked: PromptRef[] = []
    const cached = cachedPromptSource(source, {
      maxAgeMs: 60_000,
      clock,
      fallback: (ref) => {
        asked.push(ref)
        return bundled
      },
    })
    const before = new AbortController()
    before.abort()
    expect(
      await rejection(
        cached.get({ name: 'triage', label: 'production' }, { signal: before.signal }),
      ),
    ).toBe(before.signal.reason)

    const gate = deferred()
    state.gate = gate.promise
    const during = new AbortController()
    const fetching = cached.get({ name: 'triage', label: 'production' }, { signal: during.signal })
    during.abort()
    gate.open()
    expect(await rejection(fetching)).toBe(during.signal.reason)
    await settle()
    expect(asked).toEqual([])
  })

  it('FR-RES26: given a warm cache, when a prompt is fetched with an aborted signal, then it rejects with signal.reason', async () => {
    const { source } = counting((ref) => prompt(ref, '1'))
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock })
    await cached.get({ name: 'triage', version: '1' })
    const controller = new AbortController()
    controller.abort()
    expect(
      await rejection(cached.get({ name: 'triage', version: '1' }, { signal: controller.signal })),
    ).toBe(controller.signal.reason)
  })

  it('given one cachedPromptSource, when triage is fetched at version 1, at version 2 and by its bare name, then the source is called three times and each fetch gets its own text', async () => {
    const { source, calls } = counting((ref) => prompt(ref, ref.version ?? '3'))
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock })

    const texts = [
      (await cached.get({ name: 'triage', version: '1' })).text,
      (await cached.get({ name: 'triage', version: '2' })).text,
      (await cached.get({ name: 'triage' })).text,
    ]

    expect(calls.map((call) => call.ref)).toEqual([
      { name: 'triage', version: '1' },
      { name: 'triage', version: '2' },
      { name: 'triage' },
    ])
    expect(texts).toEqual([
      'Sort the tickets (v1).',
      'Sort the tickets (v2).',
      'Sort the tickets (v3).',
    ])
  })

  it('given a miss of one reference whose source call waits on a gate, when another reference is fetched, then it resolves first with its own prompt and the source is called once for each', async () => {
    const gate = deferred()
    const calls: PromptRef[] = []
    const source: PromptSource = {
      async get(ref) {
        calls.push(ref)
        if (ref.label === 'production') await gate.promise
        return prompt(ref, ref.label === 'production' ? '1' : '2')
      },
    }
    const cached = cachedPromptSource(source, { maxAgeMs: 60_000, clock })
    const settled: string[] = []

    const production = cached.get({ name: 'triage', label: 'production' }).then((got) => {
      settled.push('production')
      return got
    })
    const staging = cached.get({ name: 'triage', label: 'staging' }).then((got) => {
      settled.push('staging')
      return got
    })
    await settle()

    expect(settled).toEqual(['staging'])
    expect(await staging).toEqual({
      name: 'triage',
      version: '2',
      text: 'Sort the tickets (v2).',
      label: 'staging',
    })
    gate.open()
    expect((await production).version).toBe('1')
    expect(settled).toEqual(['staging', 'production'])
    expect(calls).toEqual([
      { name: 'triage', label: 'production' },
      { name: 'triage', label: 'staging' },
    ])
  })

  describe('FR-RES26: given cachedPromptSource(memoryPromptSource(…)), when promptSourceContract runs, then every case passes', () => {
    const cases = promptSourceContract((prompts) =>
      cachedPromptSource(memoryPromptSource(prompts), { maxAgeMs: 0, clock }),
    )
    it('FR-RES26: given the contract, then it has its seven cases', () => {
      expect(cases).toHaveLength(7)
    })
    for (const { name, run } of cases) it(name, run)
  })
})
