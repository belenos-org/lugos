// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Approvals that survive a restart (ADR 0004, section 4): FR-H1 to FR-H7, through real agent
// runs, the reference memory store and the shared ApprovalStore contract.
import type { ApprovalStore, ToolResult } from '@lugos/core'
import { fixedClock } from '@lugos/testing'
import { approvalStoreContract, type ContractCase } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { createApprovals, memoryApprovalStore } from '../../src/index.ts'
import {
  approvalTools,
  collect,
  countingSaves,
  interruptedRun,
  interrupts,
  movableClock,
  runIdOf,
  scriptedAgent,
  stopReasonOf,
  textTurn,
  toolTurn,
} from '../support/runs.ts'

const DAY = 86_400_000

describe('createApprovals', () => {
  it('FR-H1: given an agent interrupted for approval, when record stores it with assignees and a time to live, then each request is pending with createdAt and expiresAt from the clock, and the run state is stored once', async () => {
    const store = countingSaves(memoryApprovalStore())
    const approvals = createApprovals({ store, clock: fixedClock(5_000) })
    const { events, asked, first, runId } = await interruptedRun(['send_email', 'post_note'])
    expect(asked).toHaveLength(2)

    const writes = await approvals.record(events, { assignees: ['ana', 'bob'], ttlMs: 60_000 })
    expect(writes.map((write) => write.kind)).toEqual(['ok', 'ok'])
    for (const [index, { request }] of asked.entries()) {
      const name = request.call?.name ?? ''
      expect(await store.get(request.requestId)).toEqual({
        requestId: request.requestId,
        runId,
        callId: `call-${name}-${index + 1}`,
        toolName: name,
        input: { to: name },
        effect: 'external',
        requestReason: `${name} needs approval`,
        assignees: ['ana', 'bob'],
        createdAt: 5_000,
        expiresAt: 65_000,
        status: 'pending',
        version: 0,
      })
    }
    expect(store.saves).toEqual([runId])
    expect((await store.loadRun(runId))?.state).toEqual(first.state)

    for (const event of asked) await approvals.record(event, { assignees: ['ana'], ttlMs: 1 })
    expect(store.saves).toEqual([runId])
  })

  it('FR-H2: given a pending request, when it is answered, answered again identically, answered differently, and an expired request is answered, then the record holds the actor and the time, the repeat returns the same record, the different answer returns conflict and the expired one returns expired', async () => {
    const clock = movableClock(1_000)
    const approvals = createApprovals({ store: memoryApprovalStore(), clock })
    const { events, asked } = await interruptedRun(['send_email', 'post_note'])
    await approvals.record(events, { assignees: ['ana'], ttlMs: 60_000 })
    const [email, note] = asked.map((event) => event.request.requestId)

    clock.set(2_000)
    const first = await approvals.answer(email ?? '', { actor: 'ana', answer: 'approved' })
    expect(first).toMatchObject({
      kind: 'ok',
      record: { requestId: email, status: 'approved', answeredBy: 'ana', answeredAt: 2_000 },
    })

    clock.set(3_000)
    const repeat = await approvals.answer(email ?? '', { actor: 'ana', answer: 'approved' })
    expect(repeat).toEqual(first)

    const different = await approvals.answer(email ?? '', {
      actor: 'bob',
      answer: 'denied',
      reason: 'Not today.',
    })
    expect(different).toEqual({ kind: 'conflict', record: 'record' in first && first.record })

    clock.set(61_000)
    const late = await approvals.answer(note ?? '', { actor: 'ana', answer: 'approved' })
    expect(late).toMatchObject({ kind: 'expired', record: { requestId: note, status: 'expired' } })
  })

  it('FR-H3: given a run interrupted with a store, then the store serialized to JSON, when a new agent and a new store restored from it answer and resume, then the run resumes with its original runId, the approved tool runs once and the run ends with end', async () => {
    const ran: string[] = []
    const before = scriptedAgent(approvalTools(['send_email'], ran), [toolTurn('send_email')])
    const events = await collect(before.run('Send the report.'))
    const store = memoryApprovalStore()
    await createApprovals({ store, clock: fixedClock(1_000) }).record(events, {
      assignees: ['ana'],
      ttlMs: DAY,
    })
    const saved = JSON.stringify(store)

    const restored = memoryApprovalStore.fromJSON(JSON.parse(saved))
    const approvals = createApprovals({ store: restored, clock: fixedClock(2_000) })
    const [request] = await approvals.queue({ assignee: 'ana' })
    await approvals.answer(request?.requestId ?? '', { actor: 'ana', answer: 'approved' })
    const options = await approvals.resumeOptions(runIdOf(events) ?? '')
    expect(options).toMatchObject({ ready: true })
    if (!options.ready) return

    const after = scriptedAgent(approvalTools(['send_email'], ran), [textTurn('Sent.')], 'new-')
    const { resume, approvals: answers } = options
    const resumed = await collect(after.run(undefined, { resume, approvals: answers }))
    expect(runIdOf(resumed)).toBe(runIdOf(events))
    expect(ran).toEqual(['send_email'])
    expect(stopReasonOf(resumed)).toBe('end')
  })

  it('FR-H4: given a run with two approval requests, one answered, then the resumed run interrupted again, when resumeOptions is called, then called twice concurrently, then it returns ready false with pending, after the second answer the resume options, after the new interrupt only the new request is pending, and of two concurrent calls one gets the options and the other claimed', async () => {
    const ran: string[] = []
    const agent = scriptedAgent(approvalTools(['a', 'b', 'c'], ran), [
      toolTurn('a', 'b'),
      toolTurn('c'),
      textTurn('Done.'),
    ])
    const approvals = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const events = await collect(agent.run('Do a, b, then c.'))
    const runId = runIdOf(events) ?? ''
    await approvals.record(events, { assignees: ['ana'], ttlMs: DAY })
    const [a, b] = interrupts(events).map((event) => event.request.requestId)

    await approvals.answer(a ?? '', { actor: 'ana', answer: 'approved' })
    const waiting = await approvals.resumeOptions(runId)
    expect(waiting).toMatchObject({ ready: false, pending: [{ requestId: b, status: 'pending' }] })
    expect('pending' in waiting && waiting.pending).toHaveLength(1)

    await approvals.answer(b ?? '', { actor: 'ana', answer: 'approved' })
    const options = await approvals.resumeOptions(runId)
    expect(options).toMatchObject({ ready: true, approvals: { [a ?? '']: { answer: 'approved' } } })
    if (!options.ready) return

    const again = await collect(agent.run(undefined, options))
    expect(ran).toEqual(['a', 'b'])
    await approvals.record(again, { assignees: ['ana'], ttlMs: DAY })
    const [c] = interrupts(again).map((event) => event.request.requestId)
    const next = await approvals.resumeOptions(runId)
    expect('pending' in next && next.pending.map((record) => record.requestId)).toEqual([c])

    await approvals.answer(c ?? '', { actor: 'ana', answer: 'approved' })
    const both = await Promise.all([approvals.resumeOptions(runId), approvals.resumeOptions(runId)])
    expect(both.filter((outcome) => outcome.ready)).toHaveLength(1)
    expect(both.filter((outcome) => !outcome.ready)).toEqual([{ ready: false, reason: 'claimed' }])
  })

  it('FR-H5: given a request whose expiresAt has passed, when it is read and the run resumes, then it reads as expired and resumes as denied with the reason expired', async () => {
    const ran: string[] = []
    const agent = scriptedAgent(approvalTools(['send_email'], ran), [
      toolTurn('send_email'),
      textTurn('Not sent.'),
    ])
    const clock = movableClock(1_000)
    const approvals = createApprovals({ store: memoryApprovalStore(), clock })
    const events = await collect(agent.run('Send the report.'))
    await approvals.record(events, { assignees: ['ana'], ttlMs: 1_000 })
    const [requestId = ''] = interrupts(events).map((event) => event.request.requestId)

    clock.set(2_000)
    expect(await approvals.get(requestId)).toMatchObject({ status: 'expired', expiresAt: 2_000 })
    const options = await approvals.resumeOptions(runIdOf(events) ?? '')
    expect(options).toMatchObject({
      ready: true,
      approvals: { [requestId]: { answer: 'denied', reason: 'expired' } },
    })
    if (!options.ready) return

    const resumed = await collect(agent.run(undefined, options))
    const results = resumed.flatMap((event): ToolResult[] =>
      event.type === 'tool.result' ? [event.result] : [],
    )
    expect(results.map(({ kind, output }) => ({ kind, output }))).toEqual([
      { kind: 'denied', output: { code: 'denied', message: 'expired' } },
    ])
    expect(ran).toEqual([])
  })

  it('FR-H6: given requests for two assignees created at different times, when queue is called for an assignee, then it lists that assignee pending requests by creation time', async () => {
    const clock = movableClock(0)
    const approvals = createApprovals({ store: memoryApprovalStore(), clock })
    const created = async (prefix: string, at: number, assignees: readonly string[]) => {
      clock.set(at)
      const { events, first } = await interruptedRun(['send_email'], prefix)
      await approvals.record(events, { assignees, ttlMs: DAY })
      return first.request.requestId
    }
    const late = await created('late-', 300, ['ana'])
    const bobs = await created('bob-', 100, ['bob'])
    const shared = await created('shared-', 200, ['ana', 'bob'])
    const answered = await created('answered-', 50, ['ana'])
    await approvals.answer(answered, { actor: 'ana', answer: 'denied' })

    clock.set(400)
    const ids = async (assignee: string) =>
      (await approvals.queue({ assignee })).map((record) => record.requestId)
    expect(await ids('ana')).toEqual([shared, late])
    expect(await ids('bob')).toEqual([bobs, shared])
  })
})

/** Whether each contract case passed, by name. */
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

/** A planted store that answers and claims with whatever version it holds, ignoring the caller's. */
function versionBlindStore(): ApprovalStore {
  const inner = memoryApprovalStore()
  return {
    ...inner,
    async answer(requestId, _version, update) {
      const stored = await inner.get(requestId)
      return inner.answer(requestId, stored?.version ?? 0, update)
    },
    async claimRun(runId, _version) {
      const run = await inner.loadRun(runId)
      return inner.claimRun(runId, run?.version ?? 0)
    },
  }
}

describe('memoryApprovalStore', () => {
  it('FR-H7: given approvalStoreContract, when it runs against memoryApprovalStore and a planted store that ignores version, then the first passes, including the conflict on put of an existing id and a second claimRun on the same version, and the planted store fails the compare-and-set cases', async () => {
    const cases = approvalStoreContract(memoryApprovalStore)
    const names = cases.map((c) => c.name)
    expect(names.some((name) => /^put: .*existing requestId/.test(name))).toBe(true)
    expect(
      names.some((name) => /^claimRun: a second claimRun on the same version/.test(name)),
    ).toBe(true)
    expect((await outcomes(cases)).filter((outcome) => !outcome.passed)).toEqual([])

    const planted = await outcomes(approvalStoreContract(versionBlindStore))
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    const compareAndSet = names.filter((name) => name.includes('compare-and-set'))
    expect(compareAndSet).toHaveLength(2)
    expect(failed).toEqual(compareAndSet)
  })

  it('FR-DU3: given approvalStoreContract, when it runs against a planted store that drops outcomeUnknown, then the planted store fails the new case; memoryApprovalStore passes it', async () => {
    const cases = approvalStoreContract(memoryApprovalStore)
    const kept = cases.map((c) => c.name).filter((name) => /^put: keeps outcomeUnknown/.test(name))
    expect(kept).toHaveLength(1)
    expect((await outcomes(cases)).filter((outcome) => !outcome.passed)).toEqual([])

    const dropping = (): ApprovalStore => {
      const inner = memoryApprovalStore()
      return {
        ...inner,
        put: ({ outcomeUnknown: _, ...record }) => inner.put(record),
      }
    }
    const planted = await outcomes(approvalStoreContract(dropping))
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    expect(failed).toEqual(kept)
  })
})
