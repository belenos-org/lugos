// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs through the desk (ADR 0008, sections 1, 3, 4 and 8): FR-RS2, FR-LS4, FR-DU1,
// FR-DU2, FR-DU6 and FR-DU7, through real agent runs over memoryRunStore.
import type { AgentEvent, ApprovalStore, RunStore, SavePort } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { sequentialIds } from '@lugos/testing'
import { runStoreContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { createApprovals, memoryApprovalStore, memoryRunStore, runStatus } from '../../src/index.ts'
import {
  AGENT,
  consume,
  emptyWorld,
  INPUT,
  jsonDatabase,
  jsonRunStore,
  scenarioAgent,
  startProcess,
} from '../support/kill-points.ts'
import {
  collect,
  interrupts,
  movableClock,
  runIdOf,
  scriptedAgent,
  stopReasonOf,
  textTurn,
} from '../support/runs.ts'

const DAY = 86_400_000
const LEASE_MS = 1_000
const RECORDING = { assignees: ['editor'], ttlMs: DAY }

/** An approval store that records the name of each method called. */
function recordingStore(inner: ApprovalStore, calls: string[]): ApprovalStore {
  const seen =
    <A extends unknown[], R>(name: string, call: (...args: A) => R) =>
    (...args: A) => {
      calls.push(name)
      return call(...args)
    }
  return {
    saveRun: seen('saveRun', inner.saveRun),
    loadRun: seen('loadRun', inner.loadRun),
    claimRun: seen('claimRun', inner.claimRun),
    put: seen('put', inner.put),
    get: seen('get', inner.get),
    answer: seen('answer', inner.answer),
    pendingFor: seen('pendingFor', inner.pendingFor),
    forRun: seen('forRun', inner.forRun),
  }
}

/** A desk with `runs` over memory stores, a movable clock and lease ids `lease-N`. */
function durableDesk(options: { approvals?: ApprovalStore; runs?: RunStore } = {}) {
  const clock = movableClock(1_000)
  const approvals = options.approvals ?? memoryApprovalStore()
  const runs = options.runs ?? memoryRunStore()
  const desk = createApprovals({
    store: approvals,
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
  })
  return { clock, approvals, runs, desk }
}

/** The scenario's agent (search, publish, notify) in a fresh process, with run ids `<prefix>N`. */
function scenario(
  clock: ReturnType<typeof movableClock>,
  publishNeedsApproval: boolean,
  prefix = 'run-',
) {
  const process = startProcess(jsonDatabase(), emptyWorld())
  return scenarioAgent(process, { clock, ids: sequentialIds(prefix), publishNeedsApproval })
}

/** A save port that dies (never answers again) once `dies` holds for an applied save. */
function dying(port: SavePort, dies: (save: Parameters<SavePort['save']>[0]) => boolean) {
  let halt = () => {}
  const halted = new Promise<void>((resolve) => {
    halt = resolve
  })
  let dead = false
  const wrapped: SavePort = {
    journal: port.journal,
    async save(save) {
      if (dead) return new Promise(() => {})
      const result = await port.save(save)
      if (!dies(save)) return result
      dead = true
      halt()
      return new Promise(() => {})
    },
  }
  return { port: wrapped, halted }
}

const runIdIn = (events: readonly AgentEvent[]): string => runIdOf(events) ?? ''

describe('memoryRunStore', () => {
  it("FR-RS2: given memoryRunStore() from @lugos/hitl, and the harness's JSON run store, when runStoreContract runs against each, then every case passes", async () => {
    for (const makeStore of [() => memoryRunStore(), () => jsonRunStore(jsonDatabase())]) {
      const cases = runStoreContract(makeStore)
      expect(cases.length).toBeGreaterThan(0)
      for (const { name, run } of cases) await expect(run(), name).resolves.toBeUndefined()
    }
  })
})

describe('the desk with runs', () => {
  it("FR-LS4: given a desk with runs: { store: memoryRunStore(), ids, leaseMs: 1000 } and a stored run whose lease expires at T; a durableRun() port reused for a second run, one used to resume, and a resume port used for a new run, when resumeOptions is called at T − 1 and at T; the old owner then saves through its port; release with the acquired version, then with a stale one; each misused port saves, then at T − 1 it gives claimed; at T it is ready, with expiresAt T + 1,000, version one more and the next IdGen id as owner; the old owner's save answers lost; the first release removes the lease and the second changes nothing. Each misused port answers lost to its first unfitting save and throws nothing; the store is unchanged", async () => {
    // The store counts its writes: a fencing store refuses a stale write anyway, so only the count
    // shows that a stale release does not try one.
    const inner = memoryRunStore()
    let writes = 0
    const counting: RunStore = {
      ...inner,
      write(...args) {
        writes++
        return inner.write(...args)
      },
    }
    const { clock, runs, desk } = durableDesk({ runs: counting })
    const T = clock.now() + LEASE_MS
    const events = await collect(scenario(clock, true).run(INPUT))
    const [asked] = interrupts(events)
    if (asked === undefined) throw new Error('the run was not interrupted')
    // A run with nothing left to answer, so that a lease alone decides.
    const state = { ...asked.state, approvals: [] }
    const runId = state.runId
    const old = desk.durableRun()
    expect(await old.save({ point: 'created', state })).toEqual({ kind: 'ok' })
    const stored = await runs.load(runId)
    expect(stored?.lease).toEqual({ owner: 'lease-1', expiresAt: T })

    clock.set(T - 1)
    expect(await desk.resumeOptions(runId)).toEqual({ ready: false, reason: 'claimed' })
    clock.set(T)
    const ready = await desk.resumeOptions(runId)
    expect(ready).toMatchObject({ ready: true, version: (stored?.version ?? 0) + 1 })
    if (!ready.ready) return
    expect((await runs.load(runId))?.lease).toEqual({ owner: 'lease-2', expiresAt: T + LEASE_MS })
    expect(await old.save({ point: 'model', state })).toEqual({ kind: 'lost' })

    await desk.release(runId, ready.version)
    const released = await runs.load(runId)
    expect(released?.lease).toBeUndefined()
    await desk.release(runId, ready.version - 1)
    expect(await runs.load(runId)).toEqual(released)
    // A stale release while a newer lease is live changes nothing either.
    const newer = await desk.resumeOptions(runId)
    expect(newer).toMatchObject({ ready: true, version: ready.version + 1 })
    const live = await runs.load(runId)
    expect(live?.lease).toEqual({ owner: 'lease-3', expiresAt: T + LEASE_MS })
    const writesBefore = writes
    await desk.release(runId, ready.version)
    expect(await runs.load(runId)).toEqual(live)
    expect(writes).toBe(writesBefore)

    const before = JSON.stringify(await runs.load(runId))
    const other = { ...state, runId: 'run-other' }
    const third = { ...state, runId: 'run-third' }
    const reused = desk.durableRun()
    expect(await reused.save({ point: 'created', state: other })).toEqual({ kind: 'ok' })
    const reusedRecord = JSON.stringify(await runs.load('run-other'))
    const misuses: [SavePort, Parameters<SavePort['save']>[0]][] = [
      [reused, { point: 'created', state: third }],
      [desk.durableRun(), { point: 'model', state: third }],
      [desk.durableRun(), { point: 'begin', entry: { key: 'run-third:1:0' } }],
      [ready.durable, { point: 'created', state: third }],
    ]
    for (const [port, save] of misuses) {
      await expect(port.save(save), save.point).resolves.toEqual({ kind: 'lost' })
    }
    expect(JSON.stringify(await runs.load(runId))).toBe(before)
    expect(JSON.stringify(await runs.load('run-other'))).toBe(reusedRecord)
    expect(await runs.load('run-third')).toBeUndefined()
  })

  it('Regression: M5 judge findings (52eb82d): keeps two ADR 0008 rules for direct desk users: a run of another agent reads as missing before any claim, and a save port whose created save meets an existing record answers lost', async () => {
    const { clock, runs, desk } = durableDesk()
    const events = await collect(scenario(clock, true).run(INPUT, { durable: desk.durableRun() }))
    const runId = runIdIn(events)
    const asked = interrupts(events)
    await desk.record(asked, RECORDING)
    await desk.answer(asked[0]?.request.requestId ?? '', { actor: 'editor', answer: 'approved' })
    const before = JSON.stringify(await runs.load(runId))

    expect(await desk.resumeOptions(runId, { agent: 'another-agent' })).toEqual({
      ready: false,
      reason: 'missing',
    })
    expect(JSON.stringify(await runs.load(runId))).toBe(before)

    const state = asked[0]?.state
    if (state === undefined) throw new Error('the run was not interrupted')
    expect(await desk.durableRun().save({ point: 'created', state })).toEqual({ kind: 'lost' })
    expect(JSON.stringify(await runs.load(runId))).toBe(before)
    expect(await desk.resumeOptions(runId, { agent: AGENT })).toMatchObject({ ready: true })
  })

  it("FR-DU1: given an approval store double that records its calls; a desk with runs; a scenario run started with durable: desk.durableRun() and interrupted for publish's approval, when the interrupt is recorded, runAgent and resumeOptions are called before and after the answer, then the run store holds a record created with a lease from the desk's ids and clock; the approval store receives put and get but no saveRun, loadRun or claimRun; runAgent gives the agent's name from the record; before the answer resumeOptions lists the pending request; after it, it is ready with the answers and a durable port whose journal is the record's", async () => {
    const calls: string[] = []
    const created: unknown[] = []
    const inner = memoryRunStore()
    const runs: RunStore = {
      ...inner,
      create(record) {
        created.push(record.lease)
        return inner.create(record)
      },
    }
    const { clock, desk } = durableDesk({
      approvals: recordingStore(memoryApprovalStore(), calls),
      runs,
    })
    const events = await collect(scenario(clock, true).run(INPUT, { durable: desk.durableRun() }))
    const runId = runIdIn(events)
    expect(created).toEqual([{ owner: 'lease-1', expiresAt: clock.now() + LEASE_MS }])
    expect((await runs.load(runId))?.status).toBe('interrupted')

    const asked = interrupts(events)
    expect(asked).toHaveLength(1)
    await desk.record(asked, RECORDING)
    expect(await desk.runAgent(runId)).toBe(AGENT)
    const requestId = asked[0]?.request.requestId ?? ''
    expect(await desk.resumeOptions(runId)).toMatchObject({
      ready: false,
      pending: [{ requestId, status: 'pending' }],
    })
    await desk.answer(requestId, { actor: 'editor', answer: 'approved' })
    expect(await desk.runAgent(runId)).toBe(AGENT)
    const ready = await desk.resumeOptions(runId)
    const record = await runs.load(runId)
    expect(ready).toMatchObject({
      ready: true,
      resume: asked[0]?.state,
      approvals: { [requestId]: { answer: 'approved' } },
      version: record?.version,
    })
    if (!ready.ready) return
    expect(ready.durable.journal).toEqual(record?.journal)
    expect(calls).toContain('put')
    expect(calls).toContain('get')
    for (const method of ['saveRun', 'loadRun', 'claimRun']) expect(calls).not.toContain(method)
  })

  it("FR-DU2: given a desk with runs; a recovered run interrupted with an unknown-outcome request, recorded with asker: 'alice' and assign giving ['editor'], when it is recorded and answered approved with an input, then approved, then the record holds outcomeUnknown with the key and assignees: ['editor']; the answer with input returns { kind: 'invalid' } and the record stays pending; the plain approval is stored approved", async () => {
    const { clock, desk } = durableDesk()
    const killed = dying(
      desk.durableRun(),
      (save) => save.point === 'begin' && save.entry.key.endsWith(':1:1'),
    )
    const first = consume(scenario(clock, false).run(INPUT, { durable: killed.port }))
    await Promise.race([killed.halted, first.done])
    clock.set(clock.now() + LEASE_MS)
    const ready = await desk.resumeOptions('run-1')
    expect(ready.ready).toBe(true)
    if (!ready.ready) return
    const recovered = await collect(
      scenario(clock, false, 'rec-').run(undefined, {
        resume: ready.resume,
        approvals: ready.approvals,
        durable: ready.durable,
      }),
    )
    const asked = interrupts(recovered)
    expect(asked).toHaveLength(1)
    const request = asked[0]?.request
    expect(request?.outcomeUnknown).toEqual({ key: 'run-1:1:1' })
    await desk.record(asked, { ...RECORDING, asker: 'alice' })
    const requestId = request?.requestId ?? ''
    expect(await desk.get(requestId)).toMatchObject({
      outcomeUnknown: { key: 'run-1:1:1' },
      assignees: ['editor'],
      status: 'pending',
    })
    expect(
      await desk.answer(requestId, { actor: 'editor', answer: 'approved', input: { id: 'x' } }),
    ).toEqual({ kind: 'invalid' })
    expect((await desk.get(requestId))?.status).toBe('pending')
    expect(await desk.answer(requestId, { actor: 'editor', answer: 'approved' })).toMatchObject({
      kind: 'ok',
      record: { status: 'approved', outcomeUnknown: { key: 'run-1:1:1' } },
    })
  })

  it("FR-DU6: given a desk with runs: an interrupted record whose requests have no approval record; an ended record with RunEnd { stopReason: 'end', output }; an interrupted run acquired by resumeOptions, then released; a recovered run acquired, then released, when resumeOptions reads the first two; release is called on the last two, then the first gives { ready: false, reason: 'unrecorded', requests }, the run's interrupt events rebuilt from the record, and resumes nothing as denied; after record with them, resumeOptions lists them as pending. The second gives { ready: false, reason: 'ended', end } with that output. The released interrupted run reads interrupted again; the released recovered run keeps running and reads stranded", async () => {
    const { clock, runs, desk } = durableDesk()
    const events = await collect(scenario(clock, true).run(INPUT, { durable: desk.durableRun() }))
    const runId = runIdIn(events)
    const unrecorded = await desk.resumeOptions(runId)
    expect(unrecorded).toEqual({ ready: false, reason: 'unrecorded', requests: interrupts(events) })
    if (unrecorded.ready || !('requests' in unrecorded)) return
    await desk.record(unrecorded.requests, RECORDING)
    const requestId = interrupts(events)[0]?.request.requestId ?? ''
    expect(await desk.resumeOptions(runId)).toMatchObject({
      ready: false,
      pending: [{ requestId, status: 'pending' }],
    })

    const plain = scriptedAgent([], [textTurn('Done.')], 'plain-')
    const ended = await collect(plain.run('Hello.', { durable: desk.durableRun() }))
    expect(stopReasonOf(ended)).toBe('end')
    expect(await desk.resumeOptions(runIdIn(ended))).toEqual({
      ready: false,
      reason: 'ended',
      end: { stopReason: 'end', output: 'Done.' },
    })

    await desk.answer(requestId, { actor: 'editor', answer: 'approved' })
    const acquired = await desk.resumeOptions(runId)
    expect(acquired.ready).toBe(true)
    if (!acquired.ready) return
    await desk.release(runId, acquired.version)
    const released = await runs.load(runId)
    expect(released && runStatus(released, clock.now())).toEqual({ kind: 'interrupted' })

    const killed = dying(desk.durableRun(), (save) => save.point === 'reply')
    const first = consume(scenario(clock, false, 'kill-').run(INPUT, { durable: killed.port }))
    await Promise.race([killed.halted, first.done])
    clock.set(clock.now() + LEASE_MS)
    const recovered = await desk.resumeOptions('kill-1')
    expect(recovered.ready).toBe(true)
    if (!recovered.ready) return
    await desk.release('kill-1', recovered.version)
    const stranded = await runs.load('kill-1')
    expect(stranded?.status).toBe('running')
    expect(stranded && runStatus(stranded, clock.now())).toEqual({ kind: 'stranded' })
  })

  it('FR-DU7: given a desk with runs; the interrupt events of a run started without durable; the recorded events of a durable run, recorded again after that run was resumed and ended, when record is called with each, then the first throws LugosConfigError and writes no approval record. The late recording throws nothing and changes no record (put gives conflict)', async () => {
    const { clock, approvals, desk } = durableDesk()
    const loose = await collect(scenario(clock, true, 'loose-').run(INPUT))
    const looseAsked = interrupts(loose)
    expect(looseAsked).toHaveLength(1)
    await expect(desk.record(looseAsked, RECORDING)).rejects.toThrow(LugosConfigError)
    expect(await approvals.forRun('loose-1')).toEqual([])

    const events = await collect(scenario(clock, true).run(INPUT, { durable: desk.durableRun() }))
    const asked = interrupts(events)
    await desk.record(asked, RECORDING)
    const requestId = asked[0]?.request.requestId ?? ''
    await desk.answer(requestId, { actor: 'editor', answer: 'approved' })
    const ready = await desk.resumeOptions(runIdIn(events))
    expect(ready.ready).toBe(true)
    if (!ready.ready) return
    const resumed = await collect(
      scenario(clock, true, 'again-').run(undefined, {
        resume: ready.resume,
        approvals: ready.approvals,
        durable: ready.durable,
      }),
    )
    expect(stopReasonOf(resumed)).toBe('end')
    const before = await approvals.forRun(runIdIn(events))
    const writes = await desk.record(asked, RECORDING)
    expect(writes.map((write) => write.kind)).toEqual(['conflict'])
    expect(await approvals.forRun(runIdIn(events))).toEqual(before)
  })
})
