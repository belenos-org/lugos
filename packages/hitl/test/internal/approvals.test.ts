// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal tests of createApprovals and memoryApprovalStore on the sources, kept for the Node
// coverage thresholds of packages/hitl/src (the usage tests in test/usage/ run the built package,
// which Vitest's coverage does not measure). The user-facing behaviour is documented there.
import { LugosConfigError } from '@lugos/core'
import { fixedClock } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { sameJson } from '../../src/domain/requests.ts'
import { createApprovals, memoryApprovalStore } from '../../src/index.ts'
import { interruptedRun, movableClock } from '../support/runs.ts'

const DAY = 86_400_000
const options = { assignees: ['ana'], ttlMs: DAY }

async function recorded(names: readonly string[] = ['send_email']) {
  const store = memoryApprovalStore()
  const clock = movableClock(1_000)
  const approvals = createApprovals({ store, clock })
  const run = await interruptedRun(names)
  await approvals.record(run.events, options)
  const ids = run.asked.map((event) => event.request.requestId)
  return { ...run, store, clock, approvals, ids }
}

describe('record', () => {
  it('rejects a time to live that is not a positive number, and interrupts of two runs', async () => {
    const approvals = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(0) })
    const one = await interruptedRun(['a'], 'one-')
    const two = await interruptedRun(['a'], 'two-')
    for (const ttlMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(approvals.record(one.events, { assignees: [], ttlMs })).rejects.toThrow(
        LugosConfigError,
      )
    }
    await expect(approvals.record([one.first, two.first], options)).rejects.toThrow(
      LugosConfigError,
    )
  })

  it('stores nothing for events without an interrupt', async () => {
    const store = memoryApprovalStore()
    const approvals = createApprovals({ store, clock: fixedClock(0) })
    const run = await interruptedRun(['a'])
    const others = run.events.filter((event) => event.type !== 'interrupt')
    expect(await approvals.record(others, options)).toEqual([])
    expect(store.toJSON()).toEqual({ runs: [], records: [] })
  })

  it('records a middleware interrupt without tool call fields, and keeps an input that is not JSON as text', async () => {
    const store = memoryApprovalStore()
    const approvals = createApprovals({ store, clock: fixedClock(0) })
    const { first } = await interruptedRun(['a'])
    const middleware = { ...first, request: { requestId: 'mw-1', reason: 'Check the plan.' } }
    const call = { callId: 'raw-1', name: 'a', input: 'not json' }
    const raw = { ...first, request: { requestId: 'raw-1', reason: 'a needs approval', call } }
    const writes = await approvals.record([middleware, raw], options)
    expect(writes.map(({ record }) => record)).toEqual([
      expect.not.objectContaining({ callId: expect.anything() }),
      expect.objectContaining({ callId: 'raw-1', toolName: 'a', input: 'not json' }),
    ])
  })

  it('returns conflict for a requestId already stored, without overwriting it', async () => {
    const { approvals, events, store, ids } = await recorded()
    const before = await store.get(ids[0] ?? '')
    const writes = await approvals.record(events, { assignees: ['bob'], ttlMs: 5 })
    expect(writes).toEqual([{ kind: 'conflict', record: before }])
  })
})

describe('answer', () => {
  it('records one interrupt event given alone, and answers it expired once its expiresAt is reached', async () => {
    const approvals = createApprovals({ store: memoryApprovalStore(), clock: movableClock(0) })
    const { first } = await interruptedRun(['a'])
    expect(await approvals.record(first, { assignees: ['ana'], ttlMs: 1 })).toHaveLength(1)
    const clock = movableClock(1)
    const late = createApprovals({ store: memoryApprovalStore(), clock })
    await late.record(first, { assignees: ['ana'], ttlMs: 1 })
    clock.set(2)
    expect(
      await late.answer(first.request.requestId, { actor: 'ana', answer: 'approved' }),
    ).toMatchObject({ kind: 'expired' })
  })

  it('returns missing for an unknown request', async () => {
    const { approvals } = await recorded()
    expect(await approvals.answer('unknown', { actor: 'ana', answer: 'approved' })).toEqual({
      kind: 'missing',
    })
  })

  it('records an edited input, repeats it idempotently whatever the key order, and resumes with it', async () => {
    const { approvals, ids, runId } = await recorded()
    const id = ids[0] ?? ''
    const edit = { to: 'b@example.invalid', cc: ['c'] } as const
    const first = await approvals.answer(id, { actor: 'ana', answer: 'approved', input: edit })
    expect(first).toMatchObject({ kind: 'ok', record: { status: 'edited', editedInput: edit } })
    const reordered = { cc: ['c'], to: 'b@example.invalid' }
    expect(
      await approvals.answer(id, { actor: 'ana', answer: 'approved', input: reordered }),
    ).toEqual(first)
    const other = await approvals.answer(id, { actor: 'ana', answer: 'approved', input: {} })
    expect(other.kind).toBe('conflict')
    expect(await approvals.answer(id, { actor: 'ana', answer: 'approved' })).toMatchObject({
      kind: 'conflict',
    })
    expect(await approvals.resumeOptions(runId)).toMatchObject({
      ready: true,
      approvals: { [id]: { answer: 'approved', input: edit } },
    })
  })

  it('records a denial with its reason, and resumes with it', async () => {
    const { approvals, ids, runId } = await recorded(['a', 'b'])
    const [a = '', b = ''] = ids
    await approvals.answer(a, { actor: 'ana', answer: 'denied', reason: 'Not today.' })
    const denied = await approvals.answer(b, { actor: 'ana', answer: 'denied' })
    expect(denied).toMatchObject({ kind: 'ok', record: { status: 'denied' } })
    expect('record' in denied && 'reason' in denied.record).toBe(false)
    const ready = await approvals.resumeOptions(runId)
    expect('approvals' in ready && ready.approvals).toEqual({
      [a]: { answer: 'denied', reason: 'Not today.' },
      [b]: { answer: 'denied' },
    })
  })

  it('settles concurrent answers on the store version: the same answer is ok twice, a different one conflicts', async () => {
    const { approvals, ids } = await recorded(['a', 'b'])
    const [a = '', b = ''] = ids
    const same = await Promise.all([
      approvals.answer(a, { actor: 'ana', answer: 'approved' }),
      approvals.answer(a, { actor: 'ana', answer: 'approved' }),
    ])
    expect(same.map(({ kind }) => kind)).toEqual(['ok', 'ok'])
    const different = await Promise.all([
      approvals.answer(b, { actor: 'ana', answer: 'approved' }),
      approvals.answer(b, { actor: 'bob', answer: 'denied' }),
    ])
    expect(different.map(({ kind }) => kind)).toEqual(['ok', 'conflict'])
  })

  it('returns conflict when the store reports a newer version of a still pending record', async () => {
    const inner = memoryApprovalStore()
    const store = {
      ...inner,
      answer: async (requestId: string) => {
        const record = await inner.get(requestId)
        return record === undefined
          ? { kind: 'missing' as const }
          : { kind: 'conflict' as const, record }
      },
    }
    const approvals = createApprovals({ store, clock: fixedClock(0) })
    const { events, first } = await interruptedRun(['a'])
    await approvals.record(events, options)
    const outcome = await approvals.answer(first.request.requestId, {
      actor: 'ana',
      answer: 'approved',
    })
    expect(outcome).toMatchObject({ kind: 'conflict', record: { status: 'pending' } })
  })
})

describe('resumeOptions', () => {
  it('resumes an expired request as denied with the reason expired, and gives one of two concurrent callers the run', async () => {
    const { approvals, clock, ids, runId } = await recorded()
    clock.set(1_000 + DAY)
    const both = await Promise.all([approvals.resumeOptions(runId), approvals.resumeOptions(runId)])
    expect(both).toEqual([
      expect.objectContaining({
        ready: true,
        approvals: { [ids[0] ?? '']: { answer: 'denied', reason: 'expired' } },
      }),
      { ready: false, reason: 'claimed' },
    ])
  })

  it('returns missing for an unknown run, and claimed once a caller resumed it', async () => {
    const { approvals, ids, runId } = await recorded()
    expect(await approvals.resumeOptions('unknown')).toEqual({ ready: false, reason: 'missing' })
    await approvals.answer(ids[0] ?? '', { actor: 'ana', answer: 'approved' })
    expect((await approvals.resumeOptions(runId)).ready).toBe(true)
    expect(await approvals.resumeOptions(runId)).toEqual({ ready: false, reason: 'claimed' })
  })

  it('returns missing for a run recorded by another agent without claiming it, so its own agent still resumes it', async () => {
    const { approvals, ids, runId, store } = await recorded()
    await approvals.answer(ids[0] ?? '', { actor: 'ana', answer: 'approved' })
    expect(await approvals.resumeOptions(runId, { agent: 'other' })).toEqual({
      ready: false,
      reason: 'missing',
    })
    expect(await store.loadRun(runId)).toMatchObject({ claimed: false })
    expect(await approvals.resumeOptions(runId, { agent: 'assistant' })).toMatchObject({
      ready: true,
      resume: { runId, agent: 'assistant' },
      approvals: { [ids[0] ?? '']: { answer: 'approved' } },
    })
  })

  it('returns missing for a run of another agent even while its requests are pending', async () => {
    const { approvals, runId } = await recorded()
    expect(await approvals.resumeOptions(runId, { agent: 'other' })).toEqual({
      ready: false,
      reason: 'missing',
    })
    expect(await approvals.resumeOptions(runId, { agent: 'assistant' })).toMatchObject({
      ready: false,
      pending: [expect.objectContaining({ runId })],
    })
  })

  it('resumes a request that has no record as denied', async () => {
    const store = memoryApprovalStore()
    const approvals = createApprovals({ store, clock: fixedClock(0) })
    const { first, runId } = await interruptedRun(['a'])
    await store.saveRun(runId, first.state)
    expect(await approvals.resumeOptions(runId)).toMatchObject({
      ready: true,
      approvals: { [first.request.requestId]: { answer: 'denied' } },
    })
  })

  it('resumes as denied a request whose stored record belongs to another run or tool call', async () => {
    const store = memoryApprovalStore()
    const approvals = createApprovals({ store, clock: fixedClock(0) })
    const { first, runId } = await interruptedRun(['a'])
    const { requestId } = first.request
    const foreign = {
      requestId,
      assignees: [],
      createdAt: 0,
      expiresAt: DAY,
      status: 'approved',
      version: 1,
    } as const
    await store.put({ ...foreign, runId: 'other-run' })
    expect(await approvals.record([first], options)).toEqual([
      expect.objectContaining({ kind: 'conflict' }),
    ])
    expect(await approvals.resumeOptions(runId)).toMatchObject({
      ready: true,
      approvals: { [requestId]: { answer: 'denied' } },
    })

    const other = memoryApprovalStore()
    const desk = createApprovals({ store: other, clock: fixedClock(0) })
    await other.put({ ...foreign, runId, callId: 'another-call' })
    await other.saveRun(runId, first.state)
    expect(await desk.resumeOptions(runId)).toMatchObject({
      ready: true,
      approvals: { [requestId]: { answer: 'denied' } },
    })
  })
})

describe('runAgent', () => {
  it('reads the agent name of a stored run without claiming it, and undefined for an unknown run', async () => {
    const { approvals, runId, store } = await recorded()
    const before = JSON.stringify(store)
    expect(await approvals.runAgent(runId)).toBe('assistant')
    expect(await approvals.runAgent('unknown')).toBeUndefined()
    expect(JSON.stringify(store)).toBe(before)
  })
})

describe('queue and get', () => {
  it('leave out expired requests from the queue, and read unknown requests as undefined', async () => {
    const { approvals, clock, ids } = await recorded()
    expect((await approvals.queue({ assignee: 'ana' })).map((r) => r.requestId)).toEqual(ids)
    clock.set(1_000 + DAY)
    expect(await approvals.queue({ assignee: 'ana' })).toEqual([])
    expect(await approvals.get('unknown')).toBeUndefined()
  })
})

describe('memoryApprovalStore', () => {
  it('restores from its JSON form what it held, claims included', async () => {
    const { store, ids, runId, approvals } = await recorded()
    await approvals.answer(ids[0] ?? '', { actor: 'ana', answer: 'approved' })
    await approvals.resumeOptions(runId)
    const restored = memoryApprovalStore.fromJSON(JSON.parse(JSON.stringify(store)))
    expect(restored.toJSON()).toEqual(store.toJSON())
    expect(await restored.loadRun(runId)).toMatchObject({ claimed: true })
  })
})

describe('sameJson', () => {
  it('compares JSON data deeply', () => {
    expect(sameJson({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true)
    expect(sameJson([1], { 0: 1 })).toBe(false)
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false)
    expect(sameJson({ a: 1, c: 2 }, { a: 1, b: 2 })).toBe(false)
    expect(sameJson(null, {})).toBe(false)
    expect(sameJson(1, 2)).toBe(false)
  })
})
