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
  runStatus,
} from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const LEASE_MS = 30_000
const DAY = 86_400_000

/** What the outside world saw: each payment the service applied. */
type Payments = string[]

/**
 * A payment tool. `hang` makes its execution never return, as when the process dies while the
 * payment service is being called; `onPay` tells the test that the payment started.
 */
function payTool(payments: Payments, hang: boolean, onPay: () => void = () => {}): Tool {
  return {
    name: 'pay',
    description: 'Pays a supplier invoice.',
    inputSchema: { type: 'object', properties: { invoice: { type: 'string' } } },
    effect: 'write',
    execute: (_input, ctx) => {
      payments.push(ctx.idempotencyKey)
      onPay()
      return hang ? new Promise(() => {}) : 'paid'
    },
  }
}

/** The agent each process builds at start-up; only its model's script and the tool differ. */
function payer(
  payments: Payments,
  options: { hang: boolean; replies: 'first' | 'after'; onPay?: () => void },
) {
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
    tools: [payTool(payments, options.hang, options.onPay)],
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
    const first: DurableDesk = createApprovals({ store, clock, runs })
    let paying = () => {}
    const started = new Promise<void>((resolve) => {
      paying = resolve
    })
    const dying = payer(payments, { hang: true, replies: 'first', onPay: paying })
    void eventsOf(dying.run('Pay invoice F-7.', { durable: first.durableRun() }))
    await started
    expect(payments).toEqual(['pay-1:1:0'])
    expect(await first.resumeOptions('pay-1')).toEqual({ ready: false, reason: 'claimed' })

    // Process 2, once the lease has expired, takes the run over.
    now += LEASE_MS
    const desk = createApprovals({ store, clock, runs })
    // A durable desk's ready answer always carries the run's save port, to pass as `durable`.
    const taken: DurableReadiness = await desk.resumeOptions('pay-1')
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

  it('given one save port passed to two runs, when the second run starts, then its save is lost and it ends with run.error lease_lost before any tool call', async () => {
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock: { now: () => 0 },
      runs: { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })
    const payments: Payments = []
    const agent = defineAgent({
      name: 'payer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'pay', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [{ ...payTool(payments, false), needsApproval: true }],
      budget: { maxSteps: 4 },
      ids: sequentialIds('pay-'),
    })
    const port = desk.durableRun() // one port per run: this one is used twice by mistake
    await eventsOf(agent.run('Pay F-1.', { durable: port }))
    const second = await eventsOf(agent.run('Pay F-2.', { durable: port }))
    expect(second.at(-1)).toMatchObject({
      type: 'run.error',
      error: expect.objectContaining({ code: 'lease_lost' }),
    })
    expect(payments).toEqual([])
  })

  it('given a durable run answered and claimed whose resume could not start, when the claim is released at its version, then it reads interrupted and can be claimed again; a stale release, another agent and runAgent change nothing', async () => {
    const runStore = memoryRunStore()
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock: { now: () => 1_000 },
      runs: { store: runStore, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })
    const agent = defineAgent({
      name: 'payer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'pay', input: '{"invoice":"F-3"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [{ ...payTool([], false), needsApproval: true }],
      budget: { maxSteps: 4 },
      ids: sequentialIds('pay-'),
    })
    const events = await eventsOf(agent.run('Pay invoice F-3.', { durable: desk.durableRun() }))
    const [write] = await desk.record(events, { assignees: ['accounting'], ttlMs: DAY })
    await desk.answer(write?.record.requestId ?? '', { actor: 'cleo', answer: 'approved' })

    // A server routes the resume to the run's own agent; any other agent learns nothing.
    expect(await desk.runAgent('pay-1')).toBe('payer')
    expect(await desk.resumeOptions('pay-1', { agent: 'billing' })).toEqual({
      ready: false,
      reason: 'missing',
    })
    const claimed = await desk.resumeOptions('pay-1', { agent: 'payer' })
    if (!claimed.ready) throw new Error(`not ready: ${JSON.stringify(claimed)}`)

    // Say agent.run threw here: nothing ran. A stale version gives nothing back.
    await desk.release('pay-1', claimed.version - 1)
    expect(await desk.resumeOptions('pay-1')).toEqual({ ready: false, reason: 'claimed' })
    await desk.release('pay-1', claimed.version)
    const record = await runStore.load('pay-1')
    expect(record && runStatus(record, 1_000)).toEqual({ kind: 'interrupted' })
    expect(await desk.resumeOptions('pay-1')).toMatchObject({
      ready: true,
      approvals: claimed.approvals,
    })
  })
})
