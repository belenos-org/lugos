// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The cases of promptSourceContract (ADR 0015, section 8): memoryPromptSource passes every case,
// and each planted adapter fails the case that names its violation (M10 G-2). The type test that
// memoryPromptSource fits @lugos/models's PromptSource lives in packages/models/test/.
import { LugosError } from '@lugos/core'
import { memoryPromptSource } from '@lugos/testing'
import { type ContractCase, promptSourceContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

type Source = ReturnType<typeof memoryPromptSource>
type Entries = Parameters<typeof memoryPromptSource>[0]

/** The names of the failing cases. */
async function failing(cases: readonly ContractCase[]): Promise<string[]> {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

const planted =
  (edit: (inner: Source) => Source['get']) =>
  (prompts: Entries): Source => {
    const inner = memoryPromptSource(prompts)
    return { get: edit(inner) }
  }

/** An unknown label falls back to the newest version of the name. */
const newestForUnknownLabel = planted(
  (inner) => (ref, options) =>
    inner.get(ref, options).catch((error: unknown) => {
      if (ref.label === undefined) throw error
      return inner.get({ name: ref.name }, options)
    }),
)

/** The text is trimmed. */
const trimming = planted((inner) => async (ref, options) => {
  const prompt = await inner.get(ref, options)
  return { ...prompt, text: prompt.text.trim() }
})

/** An unknown name resolves to an empty prompt. */
const resolvingUnknownName = planted(
  (inner) => (ref, options) =>
    inner.get(ref, options).catch((error: unknown) => {
      if (!(error instanceof LugosError) || ref.version !== undefined || ref.label !== undefined) {
        throw error
      }
      return { name: ref.name, version: '1', text: '' }
    }),
)

describe('promptSourceContract', () => {
  it('FR-RES23: given promptSourceContract, when it runs on memoryPromptSource and on three planted adapters (newest version for an unknown label, trimmed text, an unknown name resolved), then every case passes on memoryPromptSource and each planted adapter fails at least the case naming its violation', async () => {
    const cases = promptSourceContract(memoryPromptSource)
    expect(cases.map((c) => c.name)).toEqual([
      expect.stringMatching(/^version: /),
      expect.stringMatching(/^label: /),
      expect.stringMatching(/^bare name: /),
      expect.stringMatching(/^missing: /),
      expect.stringMatching(/^reference: /),
      expect.stringMatching(/^repeat: /),
      expect.stringMatching(/^abort: /),
    ])
    expect(await failing(cases)).toEqual([])
    expect(await failing(promptSourceContract(newestForUnknownLabel))).toContainEqual(
      expect.stringMatching(/^missing: /),
    )
    expect(await failing(promptSourceContract(trimming))).toContainEqual(
      expect.stringMatching(/^version: /),
    )
    expect(await failing(promptSourceContract(resolvingUnknownName))).toEqual([
      expect.stringMatching(/^missing: /),
    ])
  })
})
