// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let a reviewer answer an approval request (approve, approve with an edited input, deny
// with a reason) and read what the answer returns. The guide shows one edited approval and one
// denial printed to the console (docs/guides/hitl.md); this file asserts every outcome a reviewer
// interface must handle: ok, the same answer repeated, conflict, expired and missing.
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { type AnswerOutcome, createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

/** A transfer tool that needs approval and records the input it ran with. */
function transferTool(sent: unknown[]): Tool {
  return {
    name: 'transfer',
    description: 'Transfers money.',
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string' }, amount: { type: 'number' } },
      required: ['to', 'amount'],
    },
    // `write`: the tool changes the application's own data. A tool that acts outside it (books a
    // table, sends a message, reaches another service) is `external`. Either can need approval.
    effect: 'write',
    needsApproval: true,
    // The input is `unknown` on a plain `Tool`; `defineTool` from `@lugos/tools` types it from a
    // schema (see its usage test `define-a-tool-from-a-schema`).
    execute: (input) => {
      sent.push(input)
      return 'sent'
    },
  }
}

/** An agent whose model asks for one transfer per request, then answers. */
function bank(sent: unknown[], transfers: number) {
  const ask = (index: number) => [
    {
      type: 'tool-call' as const,
      callId: `call-${index}`,
      name: 'transfer',
      input: JSON.stringify({ to: 'ACME', amount: 900 }),
    },
  ]
  return defineAgent({
    name: 'bank',
    model: fakeModel([
      [
        ...Array.from({ length: transfers }, (_, index) => ask(index + 1)).flat(),
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Done.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [transferTool(sent)],
    budget: { maxSteps: 4 },
    ids: sequentialIds('bank-'),
  })
}

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

const requestIdsIn = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event.request.requestId] : []))

const runIdIn = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0] ?? ''

describe('answer an approval request', () => {
  it('FR-H2: given pending requests, when one is answered, answered again identically, answered differently or by another reviewer, and another is answered at its expiresAt, then the record holds the actor and the time, the repeat returns the same record, the other answers return conflict and the late one expired', async () => {
    let now = 1_000
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => now } })
    const events = await eventsOf(bank([], 2).run('Pay ACME twice.'))
    await desk.record(events, { assignees: ['ana', 'bob'], ttlMs: 60_000 })
    const [first = '', second = ''] = requestIdsIn(events)

    now = 2_000
    // A reviewer interface reads the kind: only ok, conflict and expired carry a record.
    const approved: AnswerOutcome = await desk.answer(first, { actor: 'ana', answer: 'approved' })
    expect(approved).toMatchObject({
      kind: 'ok',
      record: { requestId: first, status: 'approved', answeredBy: 'ana', answeredAt: 2_000 },
    })
    now = 3_000
    expect(await desk.answer(first, { actor: 'ana', answer: 'approved' })).toEqual(approved)
    const stored = 'record' in approved && approved.record
    expect(await desk.answer(first, { actor: 'bob', answer: 'denied', reason: 'No.' })).toEqual({
      kind: 'conflict',
      record: stored,
    })
    // The same answer from another reviewer is not a repeat: the first reviewer's stands.
    expect(await desk.answer(first, { actor: 'bob', answer: 'approved' })).toEqual({
      kind: 'conflict',
      record: stored,
    })

    now = 61_000 // the second request's expiresAt: 1_000 + 60_000
    expect(await desk.answer(second, { actor: 'ana', answer: 'approved' })).toMatchObject({
      kind: 'expired',
      record: { requestId: second, status: 'expired' },
    })
    expect(await desk.get(second)).toMatchObject({ status: 'expired' })
    expect(await desk.answer('no-such-request', { actor: 'ana', answer: 'approved' })).toEqual({
      kind: 'missing',
    })
  })

  it('given a reviewer who approves with an edited input, when the run resumes, then the record is edited, the same edit in another key order is a repeat, any other edit is a conflict, and the tool runs with the edited input', async () => {
    const sent: unknown[] = []
    const agent = bank(sent, 1)
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const events = await eventsOf(agent.run('Pay ACME.'))
    await desk.record(events, { assignees: ['ana'], ttlMs: 60_000 })
    const [requestId = ''] = requestIdsIn(events)

    const edit = { to: 'ACME', amount: 90 }
    const edited = await desk.answer(requestId, { actor: 'ana', answer: 'approved', input: edit })
    expect(edited).toMatchObject({ kind: 'ok', record: { status: 'edited', editedInput: edit } })
    const reordered = { amount: 90, to: 'ACME' }
    expect(
      await desk.answer(requestId, { actor: 'ana', answer: 'approved', input: reordered }),
    ).toEqual(edited)
    // Any other edit, even one that only adds a field, is a different answer.
    for (const input of [{ to: 'ACME', amount: 90, memo: 'March' }, undefined]) {
      expect(
        await desk.answer(requestId, { actor: 'ana', answer: 'approved', ...(input && { input }) }),
        JSON.stringify(input),
      ).toMatchObject({ kind: 'conflict', record: { editedInput: edit } })
    }

    const ready = await desk.resumeOptions(runIdIn(events))
    if (!ready.ready) throw new Error('not ready')
    await agent.run(undefined, { resume: ready.resume, approvals: ready.approvals }).result
    expect(sent).toEqual([edit])
  })

  it('given one request denied with a reason and one without, when the run resumes, then neither tool call runs and the model receives each denial, with the reason when there is one', async () => {
    const sent: unknown[] = []
    const agent = bank(sent, 2)
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const events = await eventsOf(agent.run('Pay ACME twice.'))
    await desk.record(events, { assignees: ['ana'], ttlMs: 60_000 })
    const [first = '', second = ''] = requestIdsIn(events)

    await desk.answer(first, { actor: 'ana', answer: 'denied', reason: 'Duplicate invoice.' })
    const denied = await desk.answer(second, { actor: 'ana', answer: 'denied' })
    expect(denied).toMatchObject({ kind: 'ok', record: { status: 'denied' } })
    expect('record' in denied && 'reason' in denied.record).toBe(false)

    const ready = await desk.resumeOptions(runIdIn(events))
    if (!ready.ready) throw new Error('not ready')
    const resumed = await eventsOf(
      agent.run(undefined, { resume: ready.resume, approvals: ready.approvals }),
    )
    const results = resumed.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
    expect(results.map(({ kind, output }) => ({ kind, output }))).toEqual([
      { kind: 'denied', output: { code: 'denied', message: 'Duplicate invoice.' } },
      { kind: 'denied', output: expect.objectContaining({ code: 'denied' }) },
    ])
    expect(sent).toEqual([])
  })

  it('given two reviewers who click at the same time, when their answers race, then the same answer twice is ok twice and different answers give one ok and one conflict', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const events = await eventsOf(bank([], 2).run('Pay ACME twice.'))
    await desk.record(events, { assignees: ['ana', 'bob'], ttlMs: 60_000 })
    const [first = '', second = ''] = requestIdsIn(events)

    const same = await Promise.all([
      desk.answer(first, { actor: 'ana', answer: 'approved' }),
      desk.answer(first, { actor: 'ana', answer: 'approved' }),
    ])
    expect(same.map(({ kind }) => kind)).toEqual(['ok', 'ok'])
    const different = await Promise.all([
      desk.answer(second, { actor: 'ana', answer: 'approved' }),
      desk.answer(second, { actor: 'bob', answer: 'denied' }),
    ])
    expect(different.map(({ kind }) => kind)).toEqual(['ok', 'conflict'])
  })
})
