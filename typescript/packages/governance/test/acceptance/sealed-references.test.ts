// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The parties, the approver and the authorization in encrypted stores (ADR 0030, section 4).
import {
  type ApprovalRecord,
  type CallApproval,
  defineAgent,
  type JsonValue,
  type RunRecord,
  type SerializedRunState,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type AuditEntry, auditedAgent, auditedDesk, encrypted } from '../../src/index.ts'
import {
  callTurn,
  collect,
  DAY,
  interruptsIn,
  LEASE_MS,
  movableClock,
  textTurn,
  writeTool,
} from '../support/runs.ts'

const ISSUER = 'https://PLANTED.example.org'
const parties = {
  agent: { kind: 'agent', subject: 'spiffe://PLANTED/agents/mailer' },
  user: { kind: 'user', issuer: ISSUER, subject: 'PLANTED-user' },
} as const
const approver = { kind: 'user', issuer: ISSUER, subject: 'PLANTED-approver' } as const
const validUntil = 987_654_321_000
const authorization = { type: 'PLANTED-type', reference: 'PLANTED-grant', validUntil }

/** Encrypted stores, and the raw ones that hold their records. */
async function sealedStores() {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const keys = { current: () => ({ id: 'k1', key }), byId: () => key }
  const clock = movableClock(1_000)
  const raw = {
    runs: memoryRunStore<JsonValue>({ clock }),
    approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
  }
  const runs = encrypted(raw.runs, { keys })
  const approvals = encrypted(raw.approvals, { keys })
  return { raw, runs, approvals, clock }
}

const state: SerializedRunState = {
  version: 1,
  runId: 'r1',
  agent: 'assistant',
  messages: [],
  step: 1,
  usage: { inputTokens: 1, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
}
const run: RunRecord = { runId: 'r1', state, status: 'interrupted', version: 0, journal: [] }
const pending: ApprovalRecord = {
  requestId: 'q1',
  runId: 'r1',
  assignees: ['ana'],
  createdAt: 1_000,
  expiresAt: DAY,
  status: 'pending',
  version: 0,
}

describe('the parties, the approver and the authorization in encrypted stores', () => {
  it('FR-STO14: given texts planted in the parties of a run and in the approver and the authorization of its approval, when the raw records are read, then no planted text is there, the ids, the status, the dates, the assignees and answeredBy are readable, and the tool, authorize and the audit receive every reference', async () => {
    const { raw, runs, approvals, clock } = await sealedStores()
    const entries: AuditEntry[] = []
    const audit = { sink: (entry: AuditEntry) => void entries.push(entry), clock }
    const desk = auditedDesk(
      createApprovals({
        store: approvals,
        clock,
        runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
      }),
      audit,
    )
    const received: (CallApproval | undefined)[] = []
    const send = writeTool('send')
    const agent = auditedAgent(
      defineAgent({
        name: 'assistant',
        model: fakeModel([callTurn(['send']), textTurn('Done.')]),
        tools: [
          {
            ...send,
            execute(input, ctx) {
              received.push(ctx.approval)
              return send.execute(input, ctx)
            },
          },
        ],
        authorize({ approval }) {
          received.push(approval)
          return { kind: 'proceed' }
        },
        authorizeTimeoutMs: 100,
        budget: { maxSteps: 4 },
        clock,
        ids: sequentialIds('a-'),
      }),
      audit,
    )
    const asked = interruptsIn(
      await collect(agent.run('Send it.', { durable: desk.durableRun({ parties }) })),
    )
    await desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
    const requestId = asked[0]?.request.requestId ?? ''
    const runId = asked[0]?.state.runId ?? ''
    await desk.answer(requestId, { actor: 'ana', answer: 'approved', approver, authorization })

    const stored = { run: await raw.runs.load(runId), approval: await raw.approvals.get(requestId) }
    const text = JSON.stringify([stored, raw.approvals.toJSON()])
    expect(text).not.toContain('PLANTED')
    expect(text).not.toContain(String(validUntil))
    expect(stored).toMatchObject({
      run: { runId, status: 'interrupted' },
      approval: {
        requestId,
        runId,
        status: 'approved',
        assignees: ['ana'],
        answeredBy: 'ana',
        answeredAt: 1_000,
        createdAt: 1_000,
        expiresAt: 1_000 + DAY,
      },
    })

    const ready = await desk.resumeOptions(runId)
    if (!ready.ready) return expect.fail('not ready')
    await collect(agent.run(undefined, ready))
    const told = { requestId, approver, authorization, parties }
    expect(received).toEqual([told, told])
    expect(entries.filter(({ type }) => type === 'approval.applied')).toMatchObject([
      { approver, authorization, parties },
    ])
    expect(JSON.stringify(await raw.runs.load(runId))).not.toContain('PLANTED')
  })

  it('given records written before these fields existed, when they are opened, then they open as they were, and an answer adds the references, sealed', async () => {
    const { raw, runs, approvals } = await sealedStores()
    await runs.create(run)
    await approvals.put(pending)
    expect(await runs.load('r1')).toEqual(run)
    expect(await approvals.get('q1')).toEqual(pending)
    const answered = { status: 'denied', answeredBy: 'ana', answeredAt: 2_000, approver } as const
    expect(await approvals.answer('q1', 0, answered)).toEqual({
      kind: 'ok',
      record: { ...pending, ...answered, version: 1 },
    })
    expect(JSON.stringify(await raw.approvals.get('q1'))).not.toContain('PLANTED')
  })

  it('given a reference in clear, or one sealed for another record, where a sealed one is expected, when it is opened, then it is refused with store_decrypt_failed: whoever writes to the database cannot invent an approver', async () => {
    const { raw, runs, approvals } = await sealedStores()
    const code = 'store_decrypt_failed'
    const answer = { status: 'approved', answeredBy: 'ana', answeredAt: 2_000 } as const
    await approvals.put(pending)
    await approvals.answer('q1', 0, { ...answer, approver, authorization })
    const first = await raw.approvals.get('q1')
    const planted = [{ approver }, { authorization }, { approver: first?.approver ?? approver }]
    for (const [n, references] of planted.entries()) {
      const requestId = `q${n + 2}`
      await approvals.put({ ...pending, requestId })
      await raw.approvals.answer(requestId, 0, { ...answer, ...references })
      await expect(approvals.get(requestId)).rejects.toMatchObject({ code })
    }
    await runs.create({ ...run, parties })
    const stored = await raw.runs.load('r1')
    if (!stored) return expect.fail('no raw run')
    // All in clear, then a clear user alone, then one beside the sealed parties of the same run.
    const { user } = parties
    for (const clear of [
      parties,
      JSON.parse(JSON.stringify({ user })),
      { agent: stored.parties?.agent ?? parties.agent, user },
    ]) {
      await raw.runs.delete('r1')
      await raw.runs.create({ ...stored, parties: clear })
      await expect(runs.load('r1')).rejects.toMatchObject({ code })
    }
  })

  it('given a reference sealed for one field, when its envelope is moved into another field of the same record, then opening the record is refused with store_decrypt_failed: the grant of an approval cannot stand for its approver', async () => {
    const { raw, approvals } = await sealedStores()
    const answer = { status: 'approved', answeredBy: 'ana', answeredAt: 2_000 } as const
    await approvals.put(pending)
    await approvals.answer('q1', 0, { ...answer, approver, authorization })
    const stored = await raw.approvals.get('q1')
    if (!stored?.approver || !stored.authorization) return expect.fail('no sealed reference')
    for (const moved of [
      { approver: { ...stored.approver, subject: stored.authorization.reference } },
      { authorization: { ...stored.authorization, reference: stored.approver.subject } },
    ]) {
      await raw.approvals.delete('r1')
      expect((await raw.approvals.put({ ...stored, ...moved })).kind).toBe('ok')
      await expect(approvals.get('q1')).rejects.toMatchObject({ code: 'store_decrypt_failed' })
    }
    await raw.approvals.delete('r1')
    await raw.approvals.put(stored)
    expect(await approvals.get('q1')).toMatchObject({ approver, authorization })
  })
})
