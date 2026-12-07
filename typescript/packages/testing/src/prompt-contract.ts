// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runner-agnostic contract suite for prompt sources (ADR 0015, section 8), typed structurally as
// @lugos/models's PromptSource. Cases throw an Error naming the broken rule.
import { LugosError } from '@lugos/core'
import type { ContractCase } from './contracts.ts'
import type { PromptEntry, PromptSourceShape } from './prompts.ts'
import { canonical, expectSame } from './store-contracts.ts'

const spaced = '  Sort {ticket} by urgency — été ✓\n'
const fixture: readonly PromptEntry[] = [
  { name: 'triage', version: '1', text: spaced, labels: ['staging'] },
  { name: 'triage', version: '2', text: 'Sort {ticket} by age.', labels: ['production'] },
  { name: 'reply', version: '1', text: 'Answer {customer} politely.' },
]

/** Throws unless `promise` rejects with `expected`, or with a `LugosError` coded `expected`. */
async function expectRejection(what: string, promise: Promise<unknown>, expected: unknown) {
  const outcome = await promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  )
  if ('value' in outcome) throw new Error(`${what}: resolved with ${canonical(outcome.value)}`)
  const { error } = outcome
  const coded = error instanceof LugosError && error.code === expected
  if (!coded && error !== expected) throw new Error(`${what}: rejected with ${String(error)}`)
}

type Check = (source: PromptSourceShape) => Promise<void>

/**
 * The prompt source contract cases. `make(prompts)` returns a fresh source holding exactly
 * `prompts`; each case calls it once.
 */
export function promptSourceContract(
  make: (prompts: readonly PromptEntry[]) => PromptSourceShape | Promise<PromptSourceShape>,
): ContractCase[] {
  const cases: [string, Check][] = [
    [
      'version: a name and a version give that entry, its text unmodified, and no label',
      async (source) => {
        const prompt = await source.get({ name: 'triage', version: '1' })
        expectSame('triage@1', prompt, { name: 'triage', version: '1', text: spaced })
      },
    ],
    [
      'label: a name and a label give the version the label points to, with label set',
      async (source) => {
        const prompt = await source.get({ name: 'triage', label: 'staging' })
        expectSame('triage#staging', prompt, {
          name: 'triage',
          version: '1',
          text: spaced,
          label: 'staging',
        })
      },
    ],
    [
      'bare name: a bare name gives a concrete version, whose fetch gives the same text',
      async (source) => {
        const bare = await source.get({ name: 'reply' })
        const pinned = await source.get({ name: 'reply', version: bare.version })
        expectSame('reply then its version', [bare.version, pinned.text], ['1', bare.text])
      },
    ],
    [
      'missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found, never another version',
      async (source) => {
        const code = 'prompt_not_found'
        await expectRejection('unknown name', source.get({ name: 'missing' }), code)
        await expectRejection('unknown version', source.get({ name: 'triage', version: '9' }), code)
        await expectRejection('unknown label', source.get({ name: 'triage', label: 'beta' }), code)
      },
    ],
    [
      'reference: a version and a label together reject with a LugosError coded config_invalid',
      async (source) => {
        // The port's type forbids this reference; an untyped caller can still send it.
        const both = { name: 'triage', version: '1', label: 'staging' }
        const fetched: unknown = Reflect.apply(source.get, source, [both])
        await expectRejection('version and label', Promise.resolve(fetched), 'config_invalid')
      },
    ],
    [
      'repeat: two fetches of one version are deep-equal and JSON-safe',
      async (source) => {
        const first = await source.get({ name: 'triage', version: '2' })
        expectSame('second fetch', await source.get({ name: 'triage', version: '2' }), first)
        expectSame('JSON round trip', JSON.parse(JSON.stringify(first)), first)
        if (Object.getPrototypeOf(first) !== Object.prototype) throw new Error('not plain data')
      },
    ],
    [
      'abort: a fetch with an aborted signal rejects with signal.reason, unwrapped',
      async (source) => {
        const signal = AbortSignal.abort()
        const fetched = source.get({ name: 'triage', version: '1' }, { signal })
        await expectRejection('aborted fetch', fetched, signal.reason)
      },
    ],
  ]
  return cases.map(([name, check]) => ({ name, run: async () => check(await make(fixture)) }))
}
