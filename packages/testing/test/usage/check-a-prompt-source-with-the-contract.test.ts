// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check the prompt source your application reads its instructions from (a registry client,
// files) with promptSourceContract, and use memoryPromptSource in tests. `make(prompts)` returns
// a source holding exactly `prompts`. A cached source is shown in @lugos/models's usage tests.
import { memoryPromptSource, type PromptEntry, type PromptSourceShape } from '@lugos/testing'
import {
  type ContractCase,
  type PromptEntry as ContractEntry,
  type PromptSourceShape as ContractSource,
  promptSourceContract,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

describe('given memoryPromptSource, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of promptSourceContract(memoryPromptSource)) it(name, run)
})

describe('check a prompt source with the contract', () => {
  it('given memoryPromptSource, when prompts are read by version, label and bare name, then each resolves to a concrete version and a missing one rejects with prompt_not_found', async () => {
    const prompts = memoryPromptSource([
      { name: 'triage', version: '1', text: 'Sort the ticket.', labels: ['staging'] },
      { name: 'triage', version: '2', text: 'Sort the ticket by urgency.', labels: ['production'] },
    ])
    expect(await prompts.get({ name: 'triage', label: 'production' })).toEqual({
      name: 'triage',
      version: '2',
      text: 'Sort the ticket by urgency.',
      label: 'production',
    })
    expect((await prompts.get({ name: 'triage' })).version).toBe('2') // the last one listed
    expect((await prompts.get({ name: 'triage', version: '1' })).text).toBe('Sort the ticket.')
    await expect(prompts.get({ name: 'triage', label: 'canary' })).rejects.toMatchObject({
      code: 'prompt_not_found',
    })
  })

  it('given a source that falls back to the newest version for an unknown label, when the contract runs, then the missing case fails', async () => {
    // The error a source author meets most: an unknown label quietly serves another version.
    const newest = (entries: readonly PromptEntry[]): PromptSourceShape => {
      const inner = memoryPromptSource(entries)
      return {
        get: (ref, options) =>
          inner.get(ref, options).catch(() => inner.get({ name: ref.name }, options)),
      }
    }
    expect(await failing(promptSourceContract(newest))).toContain(
      'missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found, never another version',
    )
    expect(await failing(promptSourceContract(memoryPromptSource))).toEqual([])
    // The same types from either entry point, the shape of @lugos/models's PromptSource.
    expectTypeOf<ContractEntry>().toEqualTypeOf<PromptEntry>()
    expectTypeOf<ContractSource>().toEqualTypeOf<PromptSourceShape>()
  })
})
