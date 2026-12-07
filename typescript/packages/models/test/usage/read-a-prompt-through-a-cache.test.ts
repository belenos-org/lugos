// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: read your agent's instructions from your prompt registry by name and label, and keep
// serving them while the registry is slow or down.
// Reference: the @lugos/models README, "cachedPromptSource" and "What to know before using it".
import { type Clock, defineAgent, LugosError } from '@lugos/core'
import {
  type CachedPromptSourceOptions,
  cachedPromptSource,
  type Prompt,
  type PromptRef,
  type PromptSource,
} from '@lugos/models'
import { fakeModel } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** Your registry client: here a Map, in production an HTTP client or a database. */
function registry(prompts: Map<string, Prompt>) {
  const state = { down: false, calls: 0 }
  const source: PromptSource = {
    async get(ref, options) {
      options?.signal?.throwIfAborted()
      state.calls++
      if (state.down) throw new Error('registry unreachable')
      const key = `${ref.name}#${ref.label ?? ref.version ?? 'latest'}`
      const prompt = prompts.get(key)
      if (prompt === undefined) throw new LugosError('prompt_not_found', `no prompt ${key}`)
      return ref.label === undefined ? prompt : { ...prompt, label: ref.label }
    },
  }
  return { source, state }
}

describe('read a prompt through a cache', () => {
  it('given cachedPromptSource over your registry, when the agent is built twice from a label and the registry then goes down, then the registry is read once, the version is known, and the stale prompt keeps serving', async () => {
    const triage: Prompt = { name: 'triage', version: '7', text: 'Sort the ticket by urgency.' }
    const { source, state } = registry(new Map([['triage#production', triage]]))
    let now = 0
    const clock: Clock = { now: () => now }
    const failures: unknown[] = []
    const prompts = cachedPromptSource(source, {
      maxAgeMs: 60_000, // a label may move: read it again at most once a minute
      clock,
      onError: (error) => failures.push(error),
    })

    const prompt = await prompts.get({ name: 'triage', label: 'production' })
    const agent = defineAgent({
      name: 'triage',
      instructions: prompt.text,
      model: fakeModel([
        [
          { type: 'text-delta', delta: 'urgent' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      budget: { maxSteps: 1 },
    })
    expect((await agent.run('The site is down.').result).output).toBe('urgent')
    expect(prompt).toEqual({ ...triage, label: 'production' })

    await prompts.get({ name: 'triage', label: 'production' })
    expect(state.calls).toBe(1)

    state.down = true
    now = 120_000
    const stale = await prompts.get({ name: 'triage', label: 'production' })
    await new Promise((resolve) => setTimeout(resolve, 0)) // the revalidation runs in the background
    expect(stale.version).toBe('7')
    expect(failures).toEqual([new Error('registry unreachable')])
  })

  it('given a bundled fallback, when the registry is down on the first read, then the bundled prompt answers with its own version, and a missing prompt still rejects with prompt_not_found', async () => {
    const { source, state } = registry(new Map())
    const bundled: Prompt = { name: 'triage', version: 'bundled-1', text: 'Sort the ticket.' }
    const options: CachedPromptSourceOptions = {
      maxAgeMs: 60_000,
      clock: { now: () => 0 },
      fallback: (ref: PromptRef) => ({ ...bundled, name: ref.name }),
    }
    const prompts = cachedPromptSource(source, options)

    await expect(prompts.get({ name: 'triage', version: '7' })).rejects.toMatchObject({
      code: 'prompt_not_found',
    })
    state.down = true
    expect(await prompts.get({ name: 'triage', version: '7' })).toEqual(bundled)
    expectTypeOf(cachedPromptSource).returns.toEqualTypeOf<PromptSource>()
    // @ts-expect-error a reference names a version or a label, never both
    const both: PromptRef = { name: 'triage', version: '7', label: 'production' }
    await expect(prompts.get(both)).rejects.toMatchObject({ code: 'config_invalid' })
  })
})
