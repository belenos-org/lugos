// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES24 to FR-RES26 (plan.md, M12; ADR 0015, sections 2 and 8): cachedPromptSource keys each
// reference apart, version included, keeps one key's source call from holding up another, and
// lets a failed revalidation be retried.
import type { Clock } from '@lugos/core'
import { fixedClock } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import {
  cachedPromptSource,
  type Prompt,
  type PromptRef,
  type PromptSource,
} from '../../src/index.ts'

type Answer = (ref: PromptRef) => Prompt | Promise<Prompt>

/** A source that records each call and its reference. */
function counting(answer: Answer) {
  const calls: { ref: PromptRef }[] = []
  const source: PromptSource = {
    async get(ref) {
      calls.push({ ref })
      return answer(ref)
    },
  }
  return { source, calls }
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

const prompt = (ref: PromptRef, version: string): Prompt => ({
  name: ref.name,
  version,
  text: `Sort the tickets (v${version}).`,
  ...(ref.label === undefined ? {} : { label: ref.label }),
})

const clock: Clock = fixedClock(0)

describe('cachedPromptSource', () => {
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

  it('given a cached label whose revalidation rejected, when the source recovers and the label is fetched stale again, then that revalidation replaces the stale entry and the next fetch gets the new version', async () => {
    const outage = new Error('registry unreachable')
    let answer: Answer = (ref) => prompt(ref, '1')
    const { source, calls } = counting((ref) => answer(ref))
    const errors: unknown[] = []
    const time = manualClock()
    const cached = cachedPromptSource(source, {
      maxAgeMs: 1_000,
      clock: time,
      onError: (error) => errors.push(error),
    })
    const ref = { name: 'triage', label: 'production' }
    expect((await cached.get(ref)).version).toBe('1')

    answer = () => Promise.reject(outage)
    time.at = 5_000
    expect((await cached.get(ref)).version).toBe('1')
    await settle()
    expect(errors).toEqual([outage])

    answer = (ref) => prompt(ref, '2')
    expect((await cached.get(ref)).version).toBe('1')
    await settle()
    expect((await cached.get(ref)).version).toBe('2')
    expect(calls).toHaveLength(3)
    expect(errors).toEqual([outage])
  })
})
