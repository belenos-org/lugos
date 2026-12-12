// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Who asked, which agent acted and who approved, in the audit (ADR 0030, section 5).
import { type AuthorizationRef, type Authorize, defineAgent, type PartyRef } from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type AuditEntry, auditedAgent, auditedDesk } from '../../src/index.ts'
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

const parties = {
  agent: { kind: 'agent', subject: 'spiffe://example.org/agents/mailer' },
  user: { kind: 'user', issuer: 'https://id.example.org', subject: '00u1' },
} as const
const approver: PartyRef = { kind: 'user', issuer: 'https://id.example.org', subject: '00u2' }
const authorization: AuthorizationRef = { type: 'grant', reference: 'grant-17' }

describe('the parties in the audit', () => {
  it('FR-STO16: given a run with parties whose call is approved with an approver and an authorization, when it is audited with and without a refusal of authorize, then each entry of the agent carries the parties, the answer and its application carry the approver and the reference, and the refusal names the request', async () => {
    const clock = movableClock(1_000)
    const entries: AuditEntry[] = []
    const audit = { sink: (entry: AuditEntry) => void entries.push(entry), clock }
    const desk = auditedDesk(
      createApprovals({
        store: memoryApprovalStore(),
        clock,
        runs: { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
      }),
      audit,
    )
    for (const right of ['proceed', 'deny'] as const) {
      entries.length = 0
      const authorize: Authorize = () =>
        right === 'deny' ? { kind: 'deny', reason: 'right withdrawn' } : { kind: right }
      const agent = auditedAgent(
        defineAgent({
          name: 'assistant',
          model: fakeModel([callTurn(['send']), textTurn('Done.')]),
          tools: [writeTool('send')],
          authorize,
          authorizeTimeoutMs: 100,
          budget: { maxSteps: 4 },
          clock,
          ids: sequentialIds(`${right}-`),
        }),
        audit,
      )
      const asked = interruptsIn(
        await collect(agent.run('Send it.', { durable: desk.durableRun({ parties }) })),
      )
      await desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
      const requestId = asked[0]?.request.requestId ?? ''
      await desk.answer(requestId, { actor: 'ana', answer: 'approved', approver, authorization })
      const ready = await desk.resumeOptions(asked[0]?.state.runId ?? '')
      if (!ready.ready) return expect.fail('not ready')
      await collect(agent.run(undefined, ready))

      const of = (type: AuditEntry['type']) => entries.filter((entry) => entry.type === type)
      for (const type of ['run.started', 'approval.raised', 'run.ended'] as const) {
        const count = type === 'approval.raised' ? 1 : 2
        expect(of(type)).toMatchObject(Array.from({ length: count }, () => ({ type, parties })))
      }
      expect(of('approval.answered')).toMatchObject([
        { requestId, actor: 'ana', outcome: 'approved', approver, authorization },
      ])
      expect(of('approval.applied')).toMatchObject([
        { requestId, outcome: 'approved', parties, approver, authorization },
      ])
      expect(of('hook.decision')).toMatchObject(
        right === 'proceed'
          ? []
          : [{ hook: 'authorize', outcome: 'deny', requestId, parties, agent: 'assistant' }],
      )
    }
  })

  it('given an answer with a signed token, when the desk refuses it, then the audit entry of the refusal does not hold it', async () => {
    const clock = movableClock(1_000)
    const entries: AuditEntry[] = []
    const desk = auditedDesk(createApprovals({ store: memoryApprovalStore(), clock }), {
      sink: (entry) => void entries.push(entry),
      clock,
    })
    const agent = defineAgent({
      name: 'assistant',
      model: fakeModel([callTurn(['send'])]),
      tools: [writeTool('send')],
      budget: { maxSteps: 4 },
      clock,
      ids: sequentialIds('a-'),
    })
    const asked = interruptsIn(await collect(agent.run('Send it.')))
    await desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
    const reference = `${btoa('{"alg":"none"}').replaceAll('=', '')}.e30.c2ln`
    const answered = await desk.answer(asked[0]?.request.requestId ?? '', {
      actor: 'ana',
      answer: 'approved',
      authorization: { type: 'jwt', reference },
    })
    expect(answered).toEqual({ kind: 'invalid' })
    expect(entries.at(-1)).toMatchObject({ type: 'approval.answered', outcome: 'invalid' })
    expect(JSON.stringify(entries)).not.toContain(reference)
  })
})
