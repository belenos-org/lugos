// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep an audit trail of who started, approved and resumed a run, by wrapping the agent and
// the approval desk, and release a resume that could not be audited.
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { type AuditEntry, auditedAgent, auditedDesk } from '@lugos/governance'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const refund: Tool = {
  name: 'refund',
  description: 'Refunds an order.',
  inputSchema: { type: 'object', properties: { order: { type: 'string' } } },
  effect: 'write',
  needsApproval: true,
  execute: () => 'refunded',
}

describe('audit who decided what', () => {
  it('given an audited agent and an audited durable desk, when a run is interrupted, approved and resumed, then the trail names who did each step, holds no content, and a refused entry stops the resume before it runs', async () => {
    let now = 1_000
    const clock = { now: () => now }
    const trail: string[] = []
    // Your sink: here JSON lines. It is awaited; when it throws, the audited operation fails.
    let sinkUp = true
    const sink = (entry: AuditEntry) => {
      if (!sinkUp) throw new Error('audit log unavailable')
      trail.push(`${JSON.stringify(entry)}\n`)
    }
    const desk = auditedDesk(
      createApprovals({
        store: memoryApprovalStore({ clock }),
        clock,
        runs: { store: memoryRunStore({ clock }), ids: sequentialIds('lease-'), leaseMs: 60_000 },
      }),
      { sink, clock, tenant: 'acme' },
    )
    const callRefund = [
      { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"order":"42"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ] as const
    const answer = [
      { type: 'text-delta', delta: 'Refunded.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ] as const
    // The process that resumes starts a new model: its first model call follows the approval.
    const agentFor = (script: Parameters<typeof fakeModel>[0]) =>
      defineAgent({
        name: 'support',
        model: fakeModel(script),
        tools: [refund],
        budget: { maxSteps: 4 },
        clock,
        ids: sequentialIds('id-'),
      })
    // Build the audited agent per request: `actor` is who starts or resumes the run.
    const asUser = auditedAgent(agentFor([callRefund]), {
      sink,
      clock,
      actor: 'ada',
      tenant: 'acme',
    })

    const events: AgentEvent[] = []
    for await (const event of asUser.run('Refund order 42.', { durable: desk.durableRun() })) {
      events.push(event)
    }
    const asked = events.filter((event) => event.type === 'interrupt')
    await desk.record(asked, { assignees: ['bob'], ttlMs: 3_600_000, asker: 'ada' })
    const requestId = asked[0]?.type === 'interrupt' ? asked[0].request.requestId : ''
    await desk.answer(requestId, { actor: 'bob', answer: 'approved' })
    const runId = asked[0]?.type === 'interrupt' ? asked[0].state.runId : ''

    // A resume whose entries the sink refuses never starts: release the claim and try again.
    sinkUp = false
    await expect(desk.resumeOptions(runId)).rejects.toMatchObject({ code: 'audit_failed' })
    sinkUp = true
    const ready = await desk.resumeOptions(runId)
    if (!ready.ready) throw new Error('not ready')
    now = 2_000
    const asOperator = auditedAgent(agentFor([answer]), { sink, clock, actor: 'bob' })
    const result = await asOperator.run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
      durable: ready.durable,
    }).result
    expect(result.stopReason).toBe('end')

    const entries: AuditEntry[] = trail.map((line) => JSON.parse(line))
    expect(entries.map(({ type, actor, outcome }) => [type, actor, outcome])).toEqual([
      ['run.started', 'ada', undefined],
      ['approval.raised', 'ada', undefined],
      ['run.ended', 'ada', 'interrupted'],
      ['approval.requested', 'ada', 'ok'],
      ['approval.answered', 'bob', 'approved'],
      ['run.claimed', undefined, undefined],
      ['run.started', 'bob', undefined],
      ['approval.applied', 'bob', 'approved'],
      ['run.ended', 'bob', 'end'],
    ])
    expect(entries.every((entry) => entry.runId === runId)).toBe(true)
    // No tool input, message or output is in the trail by default; `content: 'entry'` adds only
    // the free-text reasons.
    expect(trail.join('')).not.toContain('42')
    expect(trail.join('')).not.toContain('Refunded')
  })
})
