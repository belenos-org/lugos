// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV28 (plan.md, M14; ADR 0017, section 7): a governed durable run end to end. Its stores are
// sealed with the tenant's key, audited and bound to one tenant and subject; its desk is audited.
// The process running it dies after a save point; another recovers it, a human approves the
// write, the run ends, and the subject is then forgotten. Keys are generated at run time.
import {
  type AgentEvent,
  defineAgent,
  type JsonValue,
  type ModelStreamPart,
  type SavePort,
  type Tool,
} from '@lugos/core'
import {
  type AuditEntry,
  audited,
  auditedAgent,
  auditedDesk,
  encrypted,
  forget,
  type KeyRing,
  scoped,
} from '@lugos/governance'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const TENANT = 'acme'
const SUBJECT = 'ada'
const CANARY = 'CANARY-order-4711'
const LEASE_MS = 30_000

const refund: Tool = {
  name: 'refund',
  description: 'Refunds an order.',
  inputSchema: { type: 'object', properties: { order: { type: 'string' } } },
  effect: 'write',
  needsApproval: true,
  execute: () => 'refunded',
}
const callRefund: readonly ModelStreamPart[] = [
  { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"order":"4711"}' },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const done: readonly ModelStreamPart[] = [
  { type: 'text-delta', delta: 'The order is refunded.' },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

/** The key id of `value` when it is a sealed envelope or its JSON text; else undefined. */
function envelopeIn(value: unknown): { readonly kid: string } | undefined {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  if (!('v' in parsed && 'kid' in parsed && 'iv' in parsed && 'ct' in parsed)) return undefined
  const { v, kid, iv, ct } = parsed
  const base64url = /^[\w-]+$/
  if (v !== 1 || typeof kid !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') {
    return undefined
  }
  return base64url.test(iv) && base64url.test(ct) ? { kid } : undefined
}

/**
 * The JSON text of `stored` with each sealed envelope reduced to its key id: its IV and ciphertext
 * are random base64url, which may spell any value by chance, while a value stored in clear stays.
 */
function clearText(stored: unknown): string {
  return JSON.stringify(stored, (_key, value: unknown) => {
    const envelope = envelopeIn(value)
    return envelope === undefined ? value : { kid: envelope.kid }
  })
}

/** `port`, in a process that dies after its `reply` save point: every later save hangs. */
function dyingAfterReply(port: SavePort) {
  let die = () => {}
  const died = new Promise<void>((resolve) => {
    die = resolve
  })
  let dead = false
  const dying: SavePort = {
    journal: port.journal,
    save(save) {
      if (dead) {
        die()
        return new Promise(() => {})
      }
      dead = save.point === 'reply'
      return port.save(save)
    },
  }
  return { port: dying, died }
}

describe('a governed run', () => {
  it('FR-GOV28: given a durable agent with an approval and a conversation over scoped(audited(encrypted(memory))) stores for one tenant and subject, an audited desk on them and a recording sink, when the run is killed after a save point, recovered, interrupted, resumed with an approval and its subject forgotten, then it ends end, the inner stores hold no canary of its input, the sink holds each audit entry with the tenant, and nothing of the subject is left', async () => {
    let now = 1_000
    const clock = { now: () => now }

    // One AES-256-GCM key per tenant, kept by the application: deleting it erases the tenant.
    const tenantKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const keys: KeyRing = {
      current: () => ({ id: `${TENANT}-1`, key: tenantKey }),
      byId: (id) => (id === `${TENANT}-1` ? tenantKey : undefined),
    }

    // The application's audit trail.
    const trail: AuditEntry[] = []
    const audit = { sink: (entry: AuditEntry) => void trail.push(entry), clock, tenant: TENANT }

    // Inner stores stand for the database; the documented order is scoped(audited(encrypted)).
    const inner = {
      runs: memoryRunStore<JsonValue>({ clock }),
      approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
      conversations: memoryConversationStore({ clock }),
    }
    const stores = {
      runs: audited(encrypted(inner.runs, { keys }), audit),
      approvals: audited(encrypted(inner.approvals, { keys }), audit),
      conversations: audited(encrypted(inner.conversations, { keys }), audit),
    }
    const scope = { tenant: TENANT, labels: { subject: SUBJECT } }
    const views = {
      runs: scoped(stores.runs, scope),
      approvals: scoped(stores.approvals, scope),
      conversations: scoped(stores.conversations, scope),
    }
    const desk = auditedDesk(
      createApprovals({
        store: views.approvals,
        clock,
        runs: { store: views.runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
      }),
      audit,
    )
    const agentFor = (script: readonly (readonly ModelStreamPart[])[], prefix: string) =>
      auditedAgent(
        defineAgent({
          name: 'support',
          model: fakeModel(script),
          tools: [refund],
          budget: { maxSteps: 4 },
          clock,
          ids: sequentialIds(prefix),
        }),
        { ...audit, actor: SUBJECT },
      )

    // Process 1 starts the run and dies once the model's reply is saved.
    const { port, died } = dyingAfterReply(desk.durableRun())
    const conversation = { store: views.conversations, id: `${SUBJECT}/thread-1` }
    void eventsOf(
      agentFor([callRefund], 'run-').run(`Please refund ${CANARY}.`, {
        durable: port,
        conversation,
      }),
    )
    await died

    // Process 2 recovers the run once its lease expired: the refund needs approval.
    now += LEASE_MS
    const recovering = await desk.resumeOptions('run-1')
    if (!recovering.ready) throw new Error(`not recovered: ${JSON.stringify(recovering)}`)
    const recovered = await eventsOf(
      agentFor([], 'p2-').run(undefined, {
        resume: recovering.resume,
        approvals: recovering.approvals,
        durable: recovering.durable,
        conversation: { store: views.conversations },
      }),
    )
    const asked = recovered.filter((event) => event.type === 'interrupt')
    await desk.record(asked, { assignees: ['bob'], ttlMs: 3_600_000, asker: SUBJECT })
    const [interrupt] = asked
    if (interrupt?.type !== 'interrupt') throw new Error('the refund was not asked')
    await desk.answer(interrupt.request.requestId, { actor: 'bob', answer: 'approved' })

    // A human approved: the run resumes and ends.
    const ready = await desk.resumeOptions('run-1')
    if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
    const result = await agentFor([done], 'p3-').run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
      durable: ready.durable,
      conversation: { store: views.conversations },
    }).result
    expect(result.stopReason).toBe('end')

    // The database holds no content in clear: what it stores, each sealed value reduced to its key
    // id, since random ciphertext may spell any value.
    const clear = clearText([
      await inner.runs.load('run-1', { tenant: TENANT }),
      await inner.approvals.forRun('run-1', { tenant: TENANT }),
      await inner.conversations.load(conversation.id, { last: 10 }, { tenant: TENANT }),
    ])
    expect(clear).toContain('run-1')
    expect(clear).toContain(`{"kid":"${TENANT}-1"}`)
    expect(clear).not.toContain(CANARY)
    expect(clear).not.toContain('4711')

    // The subject asks to be forgotten: runs first, then approvals, then conversations.
    const forgotten = await forget(stores, {
      labels: { subject: SUBJECT },
      scope: { tenant: TENANT },
    })
    expect(forgotten).toEqual({
      runs: ['run-1'],
      approvals: ['run-1'],
      conversations: [conversation.id],
    })
    for (const store of Object.values(stores)) {
      const left = await store.list({ limit: 10, labels: { subject: SUBJECT } }, { tenant: TENANT })
      expect(left.items).toEqual([])
    }

    const types = trail.map(({ type }) => type)
    for (const type of [
      'approval.raised',
      'approval.requested',
      'approval.answered',
      'run.claimed',
      'approval.applied',
      'run.ended',
    ]) {
      expect(types).toContain(type)
    }
    expect(trail.filter(({ type }) => type === 'store.deleted')).toHaveLength(3)
    expect(trail.every((entry) => entry.tenant === TENANT)).toBe(true)
    expect(JSON.stringify(trail)).not.toContain(CANARY)
  })
})
