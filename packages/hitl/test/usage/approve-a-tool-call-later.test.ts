// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: pause a run before a tool call that needs a human, record its requests, and resume the
// run exactly once when every request is answered. The guide runs the single-request case end to
// end (docs/guides/hitl.md, "A complete program"); this file shows several requests, a run that
// asks again, the agent check, giving a claim back, and the types an application writes against.
import { type AgentEvent, defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import {
  type AnswerInput,
  type ApprovalDesk,
  createApprovals,
  type DeskOptions,
  type InterruptEvent,
  memoryApprovalStore,
  type RecordOptions,
  type ResumeReadiness,
} from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const HOUR = 3_600_000

/** A tool that always waits for a human, and remembers each execution. */
function guarded(name: string, ran: string[]): Tool {
  return {
    name,
    description: `Runs ${name}.`,
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute: () => {
      ran.push(name)
      return `${name} done`
    },
  }
}

const calls = (...names: string[]) => [
  ...names.map((name, index) => ({
    type: 'tool-call' as const,
    callId: `call-${index + 1}`,
    name,
    input: '{}',
  })),
  { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
]
const reply = (text: string) => [
  { type: 'text-delta' as const, delta: text },
  { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
]

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

const interruptsIn = (events: readonly AgentEvent[]): InterruptEvent[] =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

describe('approve a tool call later', () => {
  it('FR-H4: given a run interrupted for two tool calls, when one is answered, then both, then the resumed run asks again, then resumeOptions lists what is still pending, gives the resume options once (a concurrent call gets claimed), and waits for the new request only', async () => {
    const ran: string[] = []
    const agent = defineAgent({
      name: 'ops',
      model: fakeModel([calls('restart_db', 'flush_cache'), calls('notify_team'), reply('Done.')]),
      tools: [guarded('restart_db', ran), guarded('flush_cache', ran), guarded('notify_team', ran)],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds('ops-'),
    })
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })

    const events = await eventsOf(agent.run('Restart the database, then tell the team.'))
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'interrupted' })
    const writes = await desk.record(events, { assignees: ['oncall'], ttlMs: HOUR })
    expect(writes.map((write) => write.kind)).toEqual(['ok', 'ok'])
    const [restart, flush] = interruptsIn(events).map((event) => event.request.requestId)
    const runId = interruptsIn(events)[0]?.state.runId ?? ''

    await desk.answer(restart ?? '', { actor: 'ana', answer: 'approved' })
    expect(await desk.resumeOptions(runId)).toEqual({
      ready: false,
      pending: [expect.objectContaining({ requestId: flush, status: 'pending' })],
    })

    await desk.answer(flush ?? '', { actor: 'ana', answer: 'approved' })
    const ready = await desk.resumeOptions(runId)
    if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
    const again = await eventsOf(
      agent.run(undefined, { resume: ready.resume, approvals: ready.approvals }),
    )
    expect(ran).toEqual(['restart_db', 'flush_cache'])

    await desk.record(again, { assignees: ['oncall'], ttlMs: HOUR })
    const [notify] = interruptsIn(again).map((event) => event.request.requestId)
    const waiting = await desk.resumeOptions(runId)
    expect('pending' in waiting && waiting.pending.map((record) => record.requestId)).toEqual([
      notify,
    ])

    await desk.answer(notify ?? '', { actor: 'ana', answer: 'approved' })
    const both = await Promise.all([desk.resumeOptions(runId), desk.resumeOptions(runId)])
    expect(both.filter((readiness) => readiness.ready)).toHaveLength(1)
    expect(both.filter((readiness) => !readiness.ready)).toEqual([
      { ready: false, reason: 'claimed' },
    ])
  })

  it('given a run recorded by agent "ops", when another agent asks for its resume options, then it reads as missing and stays unclaimed, runAgent names "ops", and "ops" still resumes it', async () => {
    const agent = defineAgent({
      name: 'ops',
      model: fakeModel([calls('restart_db'), reply('Restarted.')]),
      tools: [guarded('restart_db', [])],
      budget: { maxSteps: 4 },
      ids: sequentialIds('ops-'),
    })
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const [asked] = interruptsIn(await eventsOf(agent.run('Restart the database.')))
    if (asked === undefined) throw new Error('the run was not interrupted')
    await desk.record(asked, { assignees: ['oncall'], ttlMs: HOUR })
    const { runId } = asked.state

    // While the request is pending, and after its answer: another agent learns nothing.
    expect(await desk.resumeOptions(runId, { agent: 'billing' })).toEqual({
      ready: false,
      reason: 'missing',
    })
    await desk.answer(asked.request.requestId, { actor: 'ana', answer: 'approved' })
    expect(await desk.resumeOptions(runId, { agent: 'billing' })).toEqual({
      ready: false,
      reason: 'missing',
    })
    expect(await desk.runAgent(runId)).toBe('ops')
    expect(await desk.runAgent('no-such-run')).toBeUndefined()
    expect(await desk.resumeOptions('no-such-run')).toEqual({ ready: false, reason: 'missing' })

    expect(await desk.resumeOptions(runId, { agent: 'ops' })).toMatchObject({
      ready: true,
      approvals: { [asked.request.requestId]: { answer: 'approved' } },
    })
  })

  it('given a claimed run whose resume could not start, when the claim is released with its version, then the same answers can be claimed again; a release with any other version changes nothing', async () => {
    const agent = defineAgent({
      name: 'ops',
      model: fakeModel([calls('restart_db')]),
      tools: [guarded('restart_db', [])],
      budget: { maxSteps: 4 },
      ids: sequentialIds('ops-'),
    })
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const [asked] = interruptsIn(await eventsOf(agent.run('Restart the database.')))
    if (asked === undefined) throw new Error('the run was not interrupted')
    await desk.record(asked, { assignees: ['oncall'], ttlMs: HOUR })
    await desk.answer(asked.request.requestId, { actor: 'ana', answer: 'approved' })
    const { runId } = asked.state

    const claimed = await desk.resumeOptions(runId)
    if (!claimed.ready) throw new Error('not claimed')
    // Say agent.run threw here (a missing model key, a full queue): nothing ran.
    await desk.release(runId, claimed.version + 1)
    expect(await desk.resumeOptions(runId)).toEqual({ ready: false, reason: 'claimed' })

    await desk.release(runId, claimed.version)
    expect(await desk.resumeOptions(runId)).toMatchObject({
      ready: true,
      resume: claimed.resume,
      approvals: claimed.approvals,
    })
    await desk.release('no-such-run', 1)
  })

  it('given events without an interrupt, or the interrupts of two runs, when they are recorded, then nothing is stored for the first and the second throws LugosConfigError', async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(1_000) })
    const run = async (prefix: string) => {
      const agent = defineAgent({
        name: 'ops',
        model: fakeModel([calls('restart_db')]),
        tools: [guarded('restart_db', [])],
        budget: { maxSteps: 4 },
        ids: sequentialIds(prefix),
      })
      return eventsOf(agent.run('Restart the database.'))
    }
    const one = await run('one-')
    const two = await run('two-')

    const quiet = one.filter((event) => event.type !== 'interrupt')
    expect(await desk.record(quiet, { assignees: ['oncall'], ttlMs: HOUR })).toEqual([])
    expect(store.toJSON()).toEqual({ runs: [], records: [] })
    await expect(
      desk.record([...interruptsIn(one), ...interruptsIn(two)], { assignees: [], ttlMs: HOUR }),
    ).rejects.toThrow(LugosConfigError)
  })

  it('given a run whose second request was never recorded, or whose stored record belongs to another run, when the first is approved and the run resumes, then the other resumes as denied, never approved, and its tool does not run', async () => {
    const ran: string[] = []
    const agent = defineAgent({
      name: 'ops',
      model: fakeModel([calls('restart_db', 'flush_cache'), reply('Restarted only.')]),
      tools: [guarded('restart_db', ran), guarded('flush_cache', ran)],
      budget: { maxSteps: 4 },
      ids: sequentialIds('ops-'),
    })
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(1_000) })
    const [restart, flush] = interruptsIn(await eventsOf(agent.run('Restart and flush.')))
    if (restart === undefined || flush === undefined) throw new Error('not interrupted')

    // Only the first interrupt is recorded: the application lost the second one.
    await desk.record(restart, { assignees: ['oncall'], ttlMs: HOUR })
    await desk.answer(restart.request.requestId, { actor: 'ana', answer: 'approved' })
    const ready = await desk.resumeOptions(restart.state.runId)
    expect(ready).toMatchObject({
      ready: true,
      approvals: {
        [restart.request.requestId]: { answer: 'approved' },
        [flush.request.requestId]: { answer: 'denied' },
      },
    })
    if (!ready.ready) return
    await agent.run(undefined, { resume: ready.resume, approvals: ready.approvals }).result
    expect(ran).toEqual(['restart_db'])

    // A record approved under the same requestId, but for another run or another tool call, as a
    // faulty import could leave it, does not count either: record cannot replace it (conflict).
    const { requestId } = flush.request
    const approved = { requestId, assignees: [], createdAt: 0, expiresAt: HOUR } as const
    for (const owner of [
      { runId: 'another-run' },
      { runId: flush.state.runId, callId: 'another-call' },
    ]) {
      const other = memoryApprovalStore()
      await other.put({ ...approved, ...owner, status: 'approved', version: 1 })
      const second = createApprovals({ store: other, clock: fixedClock(1_000) })
      const writes = await second.record([restart, flush], { assignees: ['oncall'], ttlMs: HOUR })
      expect(writes.map(({ kind }) => kind)).toEqual(['ok', 'conflict'])
      await second.answer(restart.request.requestId, { actor: 'ana', answer: 'approved' })
      expect(await second.resumeOptions(restart.state.runId), owner.runId).toMatchObject({
        ready: true,
        approvals: { [requestId]: { answer: 'denied' } },
      })
    }
  })

  it('given the desk types, when an application writes against them, then a desk is built from DeskOptions, record takes RecordOptions, an answer names its actor, and ResumeReadiness narrows on ready', () => {
    const options: DeskOptions = { store: memoryApprovalStore(), clock: fixedClock(0) }
    const desk = createApprovals(options)
    expectTypeOf(desk).toEqualTypeOf<ApprovalDesk>()
    expectTypeOf<Parameters<ApprovalDesk['record']>[1]>().toEqualTypeOf<RecordOptions>()
    expectTypeOf<RecordOptions['asker']>().toEqualTypeOf<string | undefined>()
    // One interrupt event, or a run's events: the desk keeps the interrupts among them.
    expectTypeOf<readonly InterruptEvent[]>().toExtend<Parameters<ApprovalDesk['record']>[0]>()

    const answer: AnswerInput = { actor: 'ana', answer: 'denied', reason: 'Not now.' }
    expectTypeOf(answer.actor).toBeString()
    // @ts-expect-error: an answer always names the human who gave it.
    const anonymous: AnswerInput = { answer: 'approved' }
    expect(anonymous).toBeDefined()

    const read = (readiness: ResumeReadiness) => {
      if (readiness.ready) {
        expectTypeOf(readiness.version).toBeNumber()
        return readiness.approvals
      }
      // @ts-expect-error: only a ready answer carries the state to resume.
      return readiness.resume
    }
    expect(read({ ready: false, reason: 'missing' })).toBeUndefined()
  })
})
