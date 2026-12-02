// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make runs survive a crash of their process, not only a pause. A desk created with `runs`
// keeps each run's record in a `RunStore` under a lease; the next process that calls
// `resumeOptions` after the lease expired takes the run over, and a `write` tool whose outcome is
// unknown never runs again without a human's approval. The rules are in the README
// (packages/hitl/README.md, "Durable runs"); `memoryRunStore` stands for your database here.
import { type AgentEvent, defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import {
  createApprovals,
  type DurableDesk,
  type DurableReadiness,
  type DurableRuns,
  memoryApprovalStore,
  memoryRunStore,
} from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const LEASE_MS = 30_000
const DAY = 86_400_000

/** What the outside world saw: each payment the service applied. */
type Payments = string[]

/**
 * A payment tool. `hang` makes its execution never return, as when the process dies while the
 * payment service is being called.
 */
function payTool(payments: Payments, hang: boolean): Tool {
  return {
    name: 'pay',
    description: 'Pays a supplier invoice.',
    inputSchema: { type: 'object', properties: { invoice: { type: 'string' } } },
    effect: 'write',
    execute: (_input, ctx) => {
      payments.push(ctx.idempotencyKey)
      return hang ? new Promise(() => {}) : 'paid'
    },
  }
}

/** The agent each process builds at start-up; only its model's script and the tool differ. */
function payer(payments: Payments, options: { hang: boolean; replies: 'first' | 'after' }) {
  const pay = [
    { type: 'tool-call' as const, callId: 'call-1', name: 'pay', input: '{"invoice":"F-7"}' },
    { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
  ]
  const done = [
    { type: 'text-delta' as const, delta: 'Invoice F-7 is paid.' },
    { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
  ]
  return defineAgent({
    name: 'payer',
    model: fakeModel(options.replies === 'first' ? [pay] : [done, done]),
    tools: [payTool(payments, options.hang)],
    budget: { maxSteps: 4 },
    ids: sequentialIds('pay-'),
  })
}

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('recover a run after a crash', () => {
  it('given a durable run whose process died while paying, when another process resumes it after the lease, then the payment is an unknown-outcome request; once approved the run pays again with the same idempotency key and ends, and the run then reads as ended', async () => {
    let now = 1_000
    const clock = { now: () => now }
    const store = memoryApprovalStore()
    const runStore = memoryRunStore()
    const runs: DurableRuns = { store: runStore, ids: sequentialIds('lease-'), leaseMs: LEASE_MS }
    const payments: Payments = []

    // Process 1 starts the run durable, and dies during the payment: its run never returns.
    const first = createApprovals({ store, clock, runs })
    const dying = payer(payments, { hang: true, replies: 'first' })
    void eventsOf(dying.run('Pay invoice F-7.', { durable: first.durableRun() }))
    await new Promise((resolve) => setImmediate(resolve))
    expect(payments).toEqual(['pay-1:1:0'])
    expect(await first.resumeOptions('pay-1')).toEqual({ ready: false, reason: 'claimed' })

    // Process 2, once the lease has expired, takes the run over.
    now += LEASE_MS
    const desk = createApprovals({ store, clock, runs })
    const taken = await desk.resumeOptions('pay-1')
    if (!taken.ready) throw new Error(`not ready: ${JSON.stringify(taken)}`)
    const agent = payer(payments, { hang: false, replies: 'after' })
    const recovered = await eventsOf(
      agent.run(undefined, {
        resume: taken.resume,
        approvals: taken.approvals,
        durable: taken.durable,
      }),
    )
    // Nobody knows whether the payment went through: a human decides, nothing is paid twice.
    const [unknown] = recovered.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
    expect(unknown?.request.outcomeUnknown).toEqual({ key: 'pay-1:1:0' })
    expect(payments).toEqual(['pay-1:1:0'])

    // The human checks with the payment service, which has no payment for that key, and approves.
    await desk.record(recovered, { assignees: ['accounting'], ttlMs: DAY })
    const [request] = await desk.queue({ assignee: 'accounting' })
    expect(request).toMatchObject({ toolName: 'pay', outcomeUnknown: { key: 'pay-1:1:0' } })
    // The retry must send what the first attempt sent, so an edited input is refused.
    const edited = { actor: 'cleo', answer: 'approved', input: { invoice: 'F-8' } } as const
    expect(await desk.answer(request?.requestId ?? '', edited)).toEqual({ kind: 'invalid' })
    await desk.answer(request?.requestId ?? '', { actor: 'cleo', answer: 'approved' })

    const ready = await desk.resumeOptions('pay-1')
    if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
    const result = await agent.run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
      durable: ready.durable,
    }).result
    expect(result).toMatchObject({ stopReason: 'end', output: 'Invoice F-7 is paid.' })
    // The service received the same key twice, so it pays at most once.
    expect(payments).toEqual(['pay-1:1:0', 'pay-1:1:0'])

    expect(await desk.resumeOptions('pay-1')).toEqual({
      ready: false,
      reason: 'ended',
      end: { stopReason: 'end', output: 'Invoice F-7 is paid.' },
    })
  })

  it('given a durable run that paused for approval and whose process died before recording it, when resumeOptions is called, then it answers unrecorded with the interrupt events to record, and never resumes the request as denied', async () => {
    const clock = { now: () => 1_000 }
    const runs: DurableRuns = {
      store: memoryRunStore(),
      ids: sequentialIds('lease-'),
      leaseMs: LEASE_MS,
    }
    const desk = createApprovals({ store: memoryApprovalStore(), clock, runs })
    const agent = defineAgent({
      name: 'payer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'pay', input: '{"invoice":"F-9"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [{ ...payTool([], false), needsApproval: true }],
      budget: { maxSteps: 4 },
      ids: sequentialIds('pay-'),
    })
    const events = await eventsOf(agent.run('Pay invoice F-9.', { durable: desk.durableRun() }))
    const paused = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

    const readiness = await desk.resumeOptions('pay-1')
    expect(readiness).toEqual({ ready: false, reason: 'unrecorded', requests: paused })
    if (readiness.ready || !('requests' in readiness)) return
    await desk.record(readiness.requests, { assignees: ['accounting'], ttlMs: DAY })
    expect(await desk.resumeOptions('pay-1')).toMatchObject({
      ready: false,
      pending: [{ toolName: 'pay', status: 'pending' }],
    })
  })

  it('given a durable desk, when it is misconfigured or given a run started without durable, then it throws LugosConfigError', async () => {
    const store = memoryApprovalStore()
    const clock = { now: () => 0 }
    const ids = sequentialIds('lease-')
    for (const leaseMs of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        createApprovals({ store, clock, runs: { store: memoryRunStore(), ids, leaseMs } }),
      ).toThrow(LugosConfigError)
    }

    const desk = createApprovals({
      store,
      clock,
      runs: { store: memoryRunStore(), ids, leaseMs: 1 },
    })
    const agent = defineAgent({
      name: 'payer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'pay', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [{ ...payTool([], false), needsApproval: true }],
      budget: { maxSteps: 4 },
    })
    const loose = await eventsOf(agent.run('Pay.'))
    await expect(desk.record(loose, { assignees: ['accounting'], ttlMs: DAY })).rejects.toThrow(
      LugosConfigError,
    )
  })

  it('given the durable types, when an application writes against them, then createApprovals with runs gives a DurableDesk whose ready answer always carries its durable save port', () => {
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock: { now: () => 0 },
      runs: { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })
    expectTypeOf(desk).toEqualTypeOf<DurableDesk>()
    expectTypeOf(desk.resumeOptions).returns.resolves.toEqualTypeOf<DurableReadiness>()
    const portOf = (readiness: DurableReadiness) =>
      readiness.ready ? readiness.durable : undefined
    expect(portOf({ ready: false, reason: 'missing' })).toBeUndefined()
    expect(desk.durableRun().journal).toEqual([])
  })
})
