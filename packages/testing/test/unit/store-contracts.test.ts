// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Unit tests of vectorPortContract, approvalStoreContract, conversationStoreContract and
// runStoreContract: a planted adapter fails the case that names its violation.
import type { ApprovalStore, ConversationStore, VectorPort } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  approvalStoreContract,
  conversationStoreContract,
  runStoreContract,
  vectorPortContract,
} from '../../src/contracts.ts'
import { memoryConversationStore, memoryVectorPort } from '../../src/index.ts'
import { fixtureApprovalStore } from '../support/memory-approval-store.ts'
import { plantedRunStores, referenceRunStore } from '../support/run-stores.ts'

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

const vectorPort = (edit: (inner: VectorPort) => Partial<VectorPort>) => () => {
  const inner = memoryVectorPort()
  return { ...inner, ...edit(inner) }
}

const approvalStore = (edit: (inner: ApprovalStore) => Partial<ApprovalStore>) => () => {
  const inner = fixtureApprovalStore()
  return { ...inner, ...edit(inner) }
}

const conversationStore =
  (edit: (inner: ConversationStore) => Partial<ConversationStore>) => () => {
    const inner = memoryConversationStore()
    return { ...inner, ...edit(inner) }
  }

describe('vectorPortContract', () => {
  it.each([
    [
      'filter: a query returns only hits whose metadata satisfies every clause',
      vectorPort((inner) => ({
        query: (query) => inner.query({ ...query, filter: query.filter.slice(0, 1) }),
      })),
    ],
    [
      'filter: a missing key never matches, not even null, and values compare strictly',
      vectorPort((inner) => ({
        query: (query) =>
          inner.query({
            ...query,
            filter: query.filter.map((clause) =>
              Object.fromEntries(Object.entries(clause).filter(([, value]) => value !== null)),
            ),
          }),
      })),
    ],
    [
      'replaceDocument: the old chunks disappear and the new ones appear together',
      vectorPort((inner) => ({
        // Deletes, then inserts on a later task: a concurrent query sees neither version.
        async replaceDocument(document) {
          await inner.deleteDocument(document.documentId)
          await new Promise((resolve) => setTimeout(resolve, 0))
          await inner.replaceDocument(document)
        },
      })),
    ],
    [
      'fingerprint: is the last one stored, and undefined for an unknown or deleted document',
      vectorPort((inner) => {
        const prints = new Map<string, string>()
        return {
          async replaceDocument(document) {
            prints.set(document.documentId, document.fingerprint)
            await inner.replaceDocument(document)
          },
          fingerprint: async (documentId) => prints.get(documentId),
        }
      }),
    ],
    [
      'deleteDocument: removes every chunk of the document, and only those',
      vectorPort(() => ({ deleteDocument: async () => {} })),
    ],
    [
      'query: returns at most topK hits, filtered first, by similarity descending, equal similarities by id',
      vectorPort((inner) => ({
        query: async (query) =>
          (await inner.query({ ...query, filter: [] })).filter((hit) =>
            query.filter.every((clause) =>
              Object.entries(clause).every(([key, value]) => hit.metadata[key] === value),
            ),
          ),
      })),
    ],
  ])('fails "%s" for a port that breaks it', async (name, makePort) => {
    expect(await failing(vectorPortContract(makePort))).toContain(name)
  })
})

describe('approvalStoreContract', () => {
  it.each([
    [
      'put: stores a new record, and returns conflict with the stored record for an existing requestId, without overwriting it',
      approvalStore((inner) => ({
        async put(record) {
          const stored = await inner.get(record.requestId)
          return stored === undefined ? inner.put(record) : { kind: 'ok', record }
        },
      })),
    ],
    [
      'answer: with the current version, applies the update and increments the version',
      approvalStore((inner) => ({
        async answer(requestId, version, update) {
          const result = await inner.answer(requestId, version, update)
          return result.kind === 'ok'
            ? { kind: 'ok', record: { ...result.record, version } }
            : result
        },
      })),
    ],
    [
      'answer: an unknown requestId returns missing',
      approvalStore((inner) => ({
        async answer(requestId, version, update) {
          const result = await inner.answer(requestId, version, update)
          return result.kind === 'missing' ? { kind: 'conflict', record: fixtureRecord() } : result
        },
      })),
    ],
    [
      'saveRun: loadRun returns the latest state, unclaimed, with a new version on each save',
      approvalStore((inner) => ({
        async saveRun(runId, state) {
          if ((await inner.loadRun(runId)) === undefined) await inner.saveRun(runId, state)
        },
      })),
    ],
    [
      'claimRun: a second claimRun on the same version returns conflict, and an unknown run returns missing',
      approvalStore((inner) => ({
        async claimRun(runId, version) {
          const run = await inner.loadRun(runId)
          if (run === undefined) return { kind: 'missing' }
          return run.version === version
            ? { kind: 'ok', run: { ...run, claimed: true } }
            : { kind: 'conflict', run }
        },
      })),
    ],
    [
      'pendingFor: lists pending records by createdAt, for one assignee or all, expired or not',
      approvalStore((inner) => ({
        pendingFor: async (query) => [...(await inner.pendingFor(query))].reverse(),
      })),
    ],
    [
      'forRun: lists every record of the run, and only those',
      approvalStore(() => ({ forRun: async () => [] })),
    ],
  ])('fails "%s" for a store that breaks it', async (name, makeStore) => {
    expect(await failing(approvalStoreContract(makeStore))).toContain(name)
  })
})

function fixtureRecord() {
  return {
    requestId: 'planted',
    runId: 'planted',
    assignees: [],
    createdAt: 0,
    expiresAt: 0,
    status: 'pending' as const,
    version: 0,
  }
}

describe('conversationStoreContract', () => {
  it('passes against memoryConversationStore', async () => {
    expect(await failing(conversationStoreContract(memoryConversationStore))).toEqual([])
  })

  it.each([
    [
      'load: returns the exchanges whole, in append order',
      conversationStore((inner) => ({
        load: async (id, query) => [...(await inner.load(id, query))].reverse(),
      })),
    ],
    [
      'load: returns the exchanges whole, in append order',
      conversationStore((inner) => ({
        // Stores a JSON output as its text.
        load: async (id, query) =>
          (await inner.load(id, query)).map((exchange) => ({
            ...exchange,
            output:
              typeof exchange.output === 'string'
                ? exchange.output
                : JSON.stringify(exchange.output),
          })),
      })),
    ],
    [
      'load: returns the last `last` exchanges, in append order',
      conversationStore((inner) => ({ load: (id) => inner.load(id, { last: 1_000 }) })),
    ],
    [
      'load: ids are isolated: each id returns only the exchanges appended to it',
      conversationStore((inner) => ({ append: (_id, exchange) => inner.append('one', exchange) })),
    ],
    [
      'load: an unknown id returns [], in an empty store and beside other conversations',
      conversationStore((inner) => ({
        load: async (id, query) => {
          const exchanges = await inner.load(id, query)
          return exchanges.length > 0 ? exchanges : inner.load('conv-1', query)
        },
      })),
    ],
  ])('fails "%s" for a store that breaks it', async (name, makeStore) => {
    expect(await failing(conversationStoreContract(makeStore))).toContain(name)
  })
})

describe('runStoreContract', () => {
  it('passes every case against the reference store', async () => {
    expect(await failing(runStoreContract(() => referenceRunStore()))).toEqual([])
  })

  const rule = {
    create: 'create: stores a new record, which load returns whole',
    acquire: 'acquire: with the current version and a free or expired lease',
    compareAndSet: 'acquire: compare-and-set: a live lease or a stale version',
    fencing: 'write: fencing: after a takeover',
    ended: 'ended: an ended record never changes',
    journal: 'write: a journal entry replaces the one with the same key',
    concurrent: 'write: concurrent writes of distinct journal entries',
  }
  it.each([
    ['createOverwrites', rule.create],
    ['acquireIgnoresLiveLease', rule.compareAndSet],
    ['acquireIgnoresStaleVersion', rule.compareAndSet],
    ['acquireEnded', rule.ended],
    ['acquireKeepsVersion', rule.acquire],
    ['writeIgnoresFencing', rule.fencing],
    ['writeChangesEnded', rule.ended],
    ['appendsEntries', rule.journal],
    ['dropsOutcome', rule.journal],
    ['dropsAttempt', rule.journal],
    ['readsModifiesWrites', rule.concurrent],
  ] as const)('fails the case for %s', async (plant, prefix) => {
    const failed = await failing(runStoreContract(plantedRunStores[plant]))
    expect(failed).toContainEqual(expect.stringMatching(new RegExp(`^${prefix}`)))
  })

  it('fails the create case for a store whose loaded journal holds class instances, which JSON data cannot hold', async () => {
    class Entry {
      constructor(readonly key: string) {}
    }
    const makeStore = () => {
      const inner = referenceRunStore()
      return {
        ...inner,
        async load(runId: string) {
          const record = await inner.load(runId)
          if (record === undefined) return undefined
          const journal = record.journal.map((entry) =>
            entry.outcome === undefined && entry.attempt === undefined
              ? new Entry(entry.key)
              : entry,
          )
          return { ...record, journal }
        },
      }
    }
    expect(await failing(runStoreContract(makeStore))).toEqual([
      expect.stringMatching(new RegExp(`^${rule.create}`)),
    ])
  })
})
