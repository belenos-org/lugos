// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep each tenant's records apart with a view per request, record who deletes what, sweep
// old records in the documented order, and forget every record of one subject.
import type { SerializedRunState } from '@lugos/core'
import {
  type ApprovalStoreView,
  type AuditEntry,
  audited,
  type ConversationStoreView,
  type ForgetStores,
  type Forgotten,
  forget,
  type RunStoreView,
  type ScopedLifecycle,
  scoped,
} from '@lugos/governance'
import { memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { memoryConversationStore } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const state = (runId: string): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'support',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Refund order 42' }] }],
  step: 1,
  usage: { inputTokens: 10, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})

describe('keep tenants apart and forget a subject', () => {
  it('given audited managed stores and a view per tenant and subject, when records are written, swept and forgotten, then each tenant sees only its own records, each deletion gives an entry, and forget removes the subject runs first', async () => {
    let now = 1_000
    const clock = { now: () => now }
    const entries: AuditEntry[] = []
    // Build the audited stores per request too: `actor` is whoever deletes or prunes.
    const audit = { sink: (entry: AuditEntry) => void entries.push(entry), clock, actor: 'ops' }
    const runStore = audited(memoryRunStore({ clock }), audit)
    const approvalStore = audited(memoryApprovalStore({ clock }), audit)
    const conversationStore = audited(memoryConversationStore({ clock }), audit)

    // One view per request, where the tenant and the subject are known. A view is a store: pass
    // it to `createApprovals`, to `RunOptions.conversation` or to a desk's `runs`.
    const viewsFor = (tenant: string, subject: string) => {
      const scope = { tenant, labels: { subject } }
      const runs: RunStoreView = scoped(runStore, scope)
      const approvals: ApprovalStoreView = scoped(approvalStore, scope)
      const conversations: ConversationStoreView = scoped(conversationStore, scope)
      return { runs, approvals, conversations }
    }
    const acmeAda = viewsFor('acme', 'ada')
    const acmeBob = viewsFor('acme', 'bob')
    const globexAda = viewsFor('globex', 'ada')
    for (const [index, views] of [acmeAda, acmeBob, globexAda].entries()) {
      const runId = `run-${index}`
      await views.runs.create({
        runId,
        state: state(runId),
        status: 'ended',
        version: 0,
        journal: [],
      })
      await views.approvals.saveRun(runId, state(runId))
      await views.conversations.append(`thread-${index}`, { runId, input: 'Hi', output: 'Hello' })
    }

    // The same id under another tenant is another record, and a view never reads across.
    expect(await acmeAda.runs.load('run-2')).toBeUndefined()
    expect(await globexAda.runs.load('run-2')).toMatchObject({ status: 'ended' })

    // A retention sweep, from your own job: runs first, then their approvals, then the rest.
    now = 5_000
    const acme: ScopedLifecycle = scoped(runStore, { tenant: 'acme' })
    const { deleted } = await acme.prune({ before: 2_000, status: ['ended'], limit: 1 })
    for (const runId of deleted) await approvalStore.delete(runId, { tenant: 'acme' })
    expect(deleted).toEqual(['run-0'])
    expect(entries.map(({ type, store, id }) => ({ type, store, id }))).toEqual([
      { type: 'store.pruned', store: 'run', id: undefined },
      { type: 'store.deleted', store: 'approval', id: 'run-0' },
    ])
    expect(entries[0]).toMatchObject({ actor: 'ops', tenant: 'acme', count: 1, before: 2_000 })

    // Forget a subject in one tenant: empty labels are refused, never "every record".
    const stores: ForgetStores = {
      runs: runStore,
      approvals: approvalStore,
      conversations: conversationStore,
    }
    const forgotten: Forgotten = await forget(stores, {
      labels: { subject: 'bob' },
      scope: { tenant: 'acme' },
    })
    expect(forgotten).toEqual({
      runs: ['run-1'],
      approvals: ['run-1'],
      conversations: ['thread-1'],
    })
    await expect(forget(stores, { labels: {} })).rejects.toMatchObject({ code: 'config_invalid' })
    expect(await globexAda.conversations.load('thread-2', { last: 5 })).toHaveLength(1)

    // A sink that fails makes the deletion reject with audit_failed, after it took effect.
    const strict = audited(memoryRunStore({ clock }), {
      ...audit,
      sink: () => Promise.reject(new Error('log store down')),
    })
    await strict.create({ runId: 'r', state: state('r'), status: 'ended', version: 0, journal: [] })
    await expect(strict.delete('r')).rejects.toMatchObject({ code: 'audit_failed' })
    expect(await strict.load('r')).toBeUndefined()

    expectTypeOf<RunStoreView['delete']>().toEqualTypeOf<ScopedLifecycle['delete']>()
  })
})
