// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CV5: the ConversationStore contract passes against memoryConversationStore and fails at
// least one case against planted stores that ignore `last`, return exchanges out of order, or
// mix two ids. FR-IK7: the duplicate case passes against memoryConversationStore and fails
// against a planted store that stores a second exchange with the same runId.
import type { ConversationExchange, ConversationStore } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type ContractCase, conversationStoreContract } from '../../src/contracts.ts'
import { memoryConversationStore } from '../../src/index.ts'

const outcomes = async (cases: readonly ContractCase[]) =>
  Promise.all(
    cases.map(async ({ name, run }) => ({
      name,
      passed: await run().then(
        () => true,
        () => false,
      ),
    })),
  )

/** A store that returns every exchange of the id, whatever `last`. */
function ignoringLast(): ConversationStore {
  const inner = memoryConversationStore()
  return { ...inner, load: (id) => inner.load(id, { last: Number.MAX_SAFE_INTEGER }) }
}

/** A store that returns the last `last` exchanges, most recent first. */
function reversed(): ConversationStore {
  const inner = memoryConversationStore()
  return { ...inner, load: async (id, query) => [...(await inner.load(id, query))].reverse() }
}

/** A store that keeps every exchange in one list, whatever the conversation id. */
function mixing(): ConversationStore {
  const exchanges: ConversationExchange[] = []
  return {
    async load(_id, { last }) {
      return last > 0 ? exchanges.slice(-last) : []
    },
    async append(_id, exchange) {
      exchanges.push(exchange)
    },
  }
}

/** A store that appends every exchange, even one whose `runId` it already holds. */
function appendingDuplicates(): ConversationStore {
  const conversations = new Map<string, ConversationExchange[]>()
  return {
    async load(id, { last }) {
      return (conversations.get(id) ?? []).slice(-last)
    },
    async append(id, exchange) {
      conversations.set(id, [...(conversations.get(id) ?? []), exchange])
    },
  }
}

describe('conversationStoreContract', () => {
  it('FR-CV5: given conversationStoreContract, when it runs against memoryConversationStore, and against planted stores that ignore `last`, return exchanges out of order, or mix two ids, then the memory store passes: append order kept, the last `last` exchanges returned, ids isolated, `[]` for an unknown id. Each planted store fails at least one case', async () => {
    const honest = await outcomes(conversationStoreContract(memoryConversationStore))
    expect(honest.map((outcome) => outcome.name)).toEqual([
      expect.stringMatching(/append order/),
      expect.stringMatching(/last `last` exchanges/),
      expect.stringMatching(/ids are isolated/),
      expect.stringMatching(/unknown id/),
      expect.stringMatching(/same runId/),
    ])
    expect(honest.filter((outcome) => !outcome.passed)).toEqual([])

    for (const planted of [ignoringLast, reversed, mixing]) {
      const results = await outcomes(conversationStoreContract(planted))
      expect(results.filter((outcome) => !outcome.passed).length, planted.name).toBeGreaterThan(0)
    }
  })

  it("FR-IK7: given conversationStoreContract, when it runs against `memoryConversationStore`, and against a planted store that stores a second exchange with the same `runId`, then the memory store passes, keeping one exchange per `runId` and the first one's content; the planted store fails the duplicate case", async () => {
    const duplicate = /same runId/
    const honest = await outcomes(conversationStoreContract(memoryConversationStore))
    expect(honest.filter((outcome) => duplicate.test(outcome.name))).toEqual([
      { name: expect.stringMatching(duplicate), passed: true },
    ])
    const store = memoryConversationStore()
    await store.append('conv-1', { runId: 'run-1', input: 'first', output: 'kept' })
    await store.append('conv-1', { runId: 'run-1', input: 'retry', output: 'dropped' })
    expect(await store.load('conv-1', { last: 10 })).toEqual([
      { runId: 'run-1', input: 'first', output: 'kept' },
    ])

    const failed = (await outcomes(conversationStoreContract(appendingDuplicates)))
      .filter((outcome) => !outcome.passed)
      .map((outcome) => outcome.name)
    expect(failed).toEqual([expect.stringMatching(duplicate)])
  })
})
