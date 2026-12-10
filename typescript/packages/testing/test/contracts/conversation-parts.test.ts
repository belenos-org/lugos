// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED10 (plan.md, M20; ADR 0025 §5): a conversation store keeps an exchange whose input is a
// list of parts, media included, whole. The contract's case of whole exchanges holds one: it passes
// on the memory store and fails on a planted store that keeps a text input only.
import type { ConversationStore } from '@lugos/core'
import { memoryConversationStore } from '@lugos/testing'
import { conversationStoreContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

type Case = { readonly name: string; run(): Promise<void> }

/** The names of the failing cases. */
async function failing(cases: readonly Case[]): Promise<string[]> {
  const results = await Promise.all(
    cases.map(({ name, run }) =>
      run().then(
        () => undefined,
        () => name,
      ),
    ),
  )
  return results.filter((name) => name !== undefined)
}

/** A store written for text inputs: it keeps the text of an input of parts. */
function textOnly(): ConversationStore {
  const inner = memoryConversationStore()
  return {
    ...inner,
    append: (id, exchange) =>
      inner.append(id, {
        ...exchange,
        input:
          typeof exchange.input === 'string'
            ? exchange.input
            : exchange.input.map((part) => (part.type === 'text' ? part.text : '')).join(''),
      }),
  }
}

describe('conversationStoreContract with media inputs', () => {
  it('FR-MED10: given conversationStoreContract, when it runs against memoryConversationStore and against a planted store that keeps a text input only, then the memory store passes every case, and the planted store fails the case of whole exchanges alone', async () => {
    expect(await failing(conversationStoreContract(memoryConversationStore))).toEqual([])
    expect(await failing(conversationStoreContract(textOnly))).toEqual([
      'load: returns the exchanges whole, in append order',
    ])
  })
})
