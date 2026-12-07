// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check the conversation store your application writes (a database table, a file) with
// conversationStoreContract (docs/guides/testing.md, "The steps", step 5, and "Failure cases").
// `makeStore()` returns a fresh, empty store. memoryConversationStore passes; each broken store
// below fails at least one case, named after the rule it broke. An agent that continues a
// conversation through a store is shown in @lugos/core's continue-a-conversation usage test.
import type { ConversationExchange, ConversationStore } from '@lugos/core'
import { memoryConversationStore } from '@lugos/testing'
import { type ContractCase, conversationStoreContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

/** A store an application could write: one list per id. It forgets the retried-commit rule. */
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

describe('given memoryConversationStore, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of conversationStoreContract(memoryConversationStore)) it(name, run)
})

describe('check a conversation store with the contract', () => {
  it('FR-CV5: given conversationStoreContract, when it runs against memoryConversationStore, and against planted stores that ignore `last`, return exchanges out of order, or mix two ids, then the memory store passes: append order kept, the last `last` exchanges returned, ids isolated, `[]` for an unknown id. Each planted store fails at least one case', async () => {
    const cases = conversationStoreContract(memoryConversationStore)
    expect(cases.map((c) => c.name)).toEqual([
      expect.stringMatching(/append order/),
      expect.stringMatching(/last `last` exchanges/),
      expect.stringMatching(/ids are isolated/),
      expect.stringMatching(/unknown id/),
      expect.stringMatching(/same runId/),
    ])
    expect(await failing(cases)).toEqual([])

    const ignoringLast = (): ConversationStore => {
      const inner = memoryConversationStore()
      return { ...inner, load: (id) => inner.load(id, { last: Number.MAX_SAFE_INTEGER }) }
    }
    const reversed = (): ConversationStore => {
      const inner = memoryConversationStore()
      return { ...inner, load: async (id, query) => [...(await inner.load(id, query))].reverse() }
    }
    const mixing = (): ConversationStore => {
      const exchanges: ConversationExchange[] = []
      return {
        load: async (_id, { last }) => (last > 0 ? exchanges.slice(-last) : []),
        append: async (_id, exchange) => {
          exchanges.push(exchange)
        },
      }
    }
    expect(await failing(conversationStoreContract(ignoringLast))).toEqual([
      expect.stringMatching(/^load: returns the last `last` exchanges/),
    ])
    expect((await failing(conversationStoreContract(reversed))).length).toBeGreaterThan(0)
    expect((await failing(conversationStoreContract(mixing))).length).toBeGreaterThan(0)
  })

  it("FR-IK7: given conversationStoreContract, when it runs against `memoryConversationStore`, and against a planted store that stores a second exchange with the same `runId`, then the memory store passes, keeping one exchange per `runId` and the first one's content; the planted store fails the duplicate case", async () => {
    // memoryConversationStore, as a test uses it: `agent.run(input, { conversation: { store, id } })`.
    const store = memoryConversationStore()
    await store.append('conv-1', { runId: 'run-1', input: 'first', output: 'kept' })
    await store.append('conv-1', { runId: 'run-2', input: 'Score?', output: { score: 3 } })
    await store.append('conv-2', { runId: 'run-3', input: 'Yo', output: 'Hey.' })
    // A commit retried after a crash appends run-1 again, behind run-2: the first is kept.
    await store.append('conv-1', { runId: 'run-1', input: 'retry', output: 'dropped' })
    expect(await store.load('conv-1', { last: 10 })).toEqual([
      { runId: 'run-1', input: 'first', output: 'kept' },
      { runId: 'run-2', input: 'Score?', output: { score: 3 } },
    ])
    expect(await store.load('conv-1', { last: 1 })).toEqual([
      { runId: 'run-2', input: 'Score?', output: { score: 3 } },
    ])
    expect(await store.load('conv-2', { last: 10 })).toEqual([
      { runId: 'run-3', input: 'Yo', output: 'Hey.' },
    ])
    expect(await store.load('conv-3', { last: 10 })).toEqual([])

    // The error a store author meets most: a commit retried after a crash stores twice.
    const failed = await failing(conversationStoreContract(appendingDuplicates))
    expect(failed).toEqual([
      'append: an exchange with the same runId as a stored one stores nothing, and the first is kept',
    ])
  })
})
