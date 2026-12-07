// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The edges of the audit wrappers and `forget` (ADR 0017, sections 4 and 6): the pure entry fold,
// a consumer that breaks out or reads only `result`, pass-through methods, non-durable desks,
// sinks that throw a non-error, and `forget` over more than one page.
import {
  type ApprovalRecord,
  defineAgent,
  type ModelStreamPart,
  type SerializedRunState,
} from '@lugos/core'
import { askTool, createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, fixedClock, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import {
  type AuditEntry,
  audited,
  auditedAgent,
  auditedDesk,
  forget,
  scoped,
} from '../../src/index.ts'
import {
  callTurn,
  collect,
  DAY,
  interruptsIn,
  movableClock,
  scripted,
  textTurn,
  writeTool,
} from '../support/runs.ts'

const state = (runId: string): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'assistant',
  messages: [],
  step: 1,
  usage: { inputTokens: 0, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [
    {
      requestId: 'q1',
      reason: 'send needs approval',
      call: { callId: 'c1', name: 'send', input: '{}' },
      effect: 'write',
    },
    { requestId: 'q2', reason: 'ask needs an answer' },
  ],
})

const askTurn: readonly ModelStreamPart[] = [
  {
    type: 'tool-call',
    callId: 'call-ask',
    name: 'ask',
    input: JSON.stringify({
      message: 'Which?',
      requestedSchema: { type: 'object', properties: { pick: { type: 'string' } } },
    }),
  },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]

const record = (fields: Partial<ApprovalRecord>): ApprovalRecord => ({
  requestId: 'q1',
  runId: 'r1',
  assignees: ['ana'],
  createdAt: 0,
  expiresAt: DAY,
  status: 'pending',
  version: 0,
  ...fields,
})

describe('the audit entry fold', () => {
  it('given a hook that guides once and a run resumed with a declined elicitation, a reason and an answer key naming no request, when they are audited with content, then guide keeps its feedback as the reason, the declined request is denied with code decline and its reason, and the extra key gives nothing', async () => {
    const entries: AuditEntry[] = []
    const audit = {
      sink: (entry: AuditEntry) => void entries.push(entry),
      clock: fixedClock(0),
      content: 'entry' as const,
    }
    let guided = false
    const agent = auditedAgent(
      defineAgent({
        name: 'assistant',
        model: fakeModel([askTurn, askTurn]),
        tools: [askTool()],
        middleware: [
          {
            afterModel: () => {
              if (guided) return { kind: 'proceed' }
              guided = true
              return { kind: 'guide', feedback: 'shorter' }
            },
          },
        ],
        budget: { maxSteps: 4 },
        clock: fixedClock(0),
        ids: sequentialIds('g-'),
      }),
      audit,
    )
    const [asked] = interruptsIn(await collect(agent.run('Ask me.')))
    if (asked === undefined) return expect.fail('not interrupted')
    expect(entries.find(({ type }) => type === 'hook.decision')).toMatchObject({
      hook: 'afterModel',
      outcome: 'guide',
      reason: 'shorter',
    })

    entries.length = 0
    const resumed = auditedAgent(
      defineAgent({
        name: 'assistant',
        model: fakeModel([textTurn('Fine.')]),
        tools: [askTool()],
        budget: { maxSteps: 4 },
        clock: fixedClock(0),
        ids: sequentialIds('h-'),
      }),
      audit,
    )
    const { requestId } = asked.request
    await resumed.run(undefined, {
      resume: asked.state,
      approvals: {
        [requestId]: { answer: 'denied', action: 'decline', reason: 'not now' },
        other: { answer: 'approved' },
      },
    }).result
    expect(entries.filter(({ type }) => type === 'approval.applied')).toEqual([
      {
        type: 'approval.applied',
        at: 0,
        runId: asked.state.runId,
        agent: 'assistant',
        requestId,
        callId: 'call-ask',
        toolName: 'ask',
        effect: 'read',
        outcome: 'denied',
        code: 'decline',
        reason: 'not now',
      },
    ])
  })
})

describe('the audited agent as a run handle', () => {
  it('given an audited run, when its consumer breaks out early, then the inner run is aborted and every remaining event is still audited; a second iteration throws run_consumed', async () => {
    const entries: AuditEntry[] = []
    const agent = auditedAgent(
      scripted([writeTool('send')], [textTurn('Hello.')], fixedClock(0), 'a-'),
      {
        sink: (entry) => void entries.push(entry),
        clock: fixedClock(0),
      },
    )
    const handle = agent.run('Hi.')
    for await (const event of handle) {
      if (event.type === 'run.started') break
    }
    expect(entries.map(({ type, outcome }) => [type, outcome])).toEqual([
      ['run.started', undefined],
      ['run.ended', 'aborted'],
    ])
    expect(() => handle[Symbol.asyncIterator]()).toThrow('already consumed')
    expect((await handle.result).stopReason).toBe('aborted')
  })

  it('given an audited run whose consumer reads only result, or reads result after breaking, when it ends, then the result is the inner result and every entry is written', async () => {
    const entries: AuditEntry[] = []
    const options = { sink: (entry: AuditEntry) => void entries.push(entry), clock: fixedClock(0) }
    const agent = auditedAgent(scripted([], [textTurn('Hello.')], fixedClock(0), 'b-'), options)
    expect((await agent.run('Hi.').result).output).toBe('Hello.')
    expect(entries.map(({ type }) => type)).toEqual(['run.started', 'run.ended'])

    const again = auditedAgent(scripted([], [textTurn('Again.')], fixedClock(0), 'b2-'), options)
    const read = again.run('Again.')
    const iterator = read[Symbol.asyncIterator]()
    await iterator.next()
    const result = read.result
    await iterator.return?.()
    expect((await result).stopReason).toBe('end')
  })

  it('given a sink that throws a string, when a run is audited, then the run ends with run.error audit_failed naming it', async () => {
    const agent = auditedAgent(scripted([], [textTurn('Hello.')], fixedClock(0), 'c-'), {
      sink: () => {
        throw 'disk full'
      },
      clock: fixedClock(0),
    })
    const result = await agent.run('Hi.').result
    expect(result.error).toMatchObject({
      code: 'audit_failed',
      message: expect.stringContaining('disk full'),
    })
    expect(result.output).toBeUndefined()
  })
})

describe('the audited desk and audited stores, beyond deletion', () => {
  it('given an audited non-durable desk, when a run is recorded, read, queued and released, then get, queue and runAgent pass through unaudited, release gives run.released, and the desk is not durable', async () => {
    const clock = movableClock(1_000)
    const entries: AuditEntry[] = []
    const desk = auditedDesk(createApprovals({ store: memoryApprovalStore(), clock }), {
      sink: (entry) => void entries.push(entry),
      clock,
      tenant: 'A',
    })
    expect('durableRun' in desk).toBe(false)
    const asked = interruptsIn(
      await collect(scripted([writeTool('send')], [callTurn(['send'])], clock, 'd-').run('Send.')),
    )
    await desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
    const [interrupt] = asked
    if (interrupt === undefined) return expect.fail('not interrupted')
    const { requestId } = interrupt.request
    const { runId } = interrupt.state
    entries.length = 0
    expect(await desk.get(requestId)).toMatchObject({ status: 'pending' })
    expect(await desk.queue({ assignee: 'ana' })).toHaveLength(1)
    expect(await desk.runAgent(runId)).toBe('assistant')
    expect(entries).toEqual([])
    await desk.answer(requestId, { actor: 'ana', answer: 'approved' })
    const ready = await desk.resumeOptions(runId)
    if (!ready.ready) return expect.fail('not ready')
    await desk.release(runId, ready.version)
    expect(entries.map(({ type, tenant }) => [type, tenant])).toEqual([
      ['approval.answered', 'A'],
      ['run.claimed', 'A'],
      ['run.released', 'A'],
    ])
  })

  it('given audited managed stores, when every method other than delete and prune is called, then each returns what the store returns and gives no entry', async () => {
    const entries: AuditEntry[] = []
    const options = { sink: (entry: AuditEntry) => void entries.push(entry), clock: fixedClock(0) }
    const runs = audited(memoryRunStore({ clock: fixedClock(0) }), options)
    const lease = { owner: 'o', expiresAt: 100 }
    await runs.create({
      runId: 'r1',
      state: state('r1'),
      status: 'interrupted',
      version: 0,
      journal: [],
    })
    expect(await runs.acquire('r1', 0, lease, 0)).toMatchObject({ kind: 'ok' })
    expect(await runs.write('r1', { owner: 'o', version: 1 }, { expiresAt: null })).toEqual({
      kind: 'ok',
    })
    const approvals = audited(memoryApprovalStore({ clock: fixedClock(0) }), options)
    await approvals.saveRun('r1', state('r1'))
    const version = (await approvals.loadRun('r1'))?.version ?? -1
    expect(await approvals.claimRun('r1', version)).toMatchObject({ kind: 'ok' })
    expect(await approvals.put(record({}))).toMatchObject({ kind: 'ok' })
    expect(await approvals.get('q1')).toMatchObject({ status: 'pending' })
    expect(
      await approvals.answer('q1', 0, { status: 'approved', answeredBy: 'ana' }),
    ).toMatchObject({ kind: 'ok' })
    expect(await approvals.forRun('r1')).toHaveLength(1)
    expect(await approvals.pendingFor({})).toEqual([])
    expect(await approvals.list({ limit: 5 })).toMatchObject({ items: [{ id: 'r1' }] })
    const conversations = audited(memoryConversationStore({ clock: fixedClock(0) }), options)
    await conversations.append('c1', { runId: 'r1', input: 'Hi', output: 'Hello' })
    expect(await conversations.load('c1', { last: 1 })).toHaveLength(1)
    expect(entries).toEqual([])
  })

  it('given more than one page of records of a subject in one store and no other store, when forget runs, then it pages through every record and deletes them all', async () => {
    const runs = memoryRunStore({ clock: fixedClock(0) })
    const view = scoped(runs, { labels: { subject: 'u1' } })
    for (let index = 0; index < 1_002; index++) {
      const runId = `r${index}`
      await view.create({ runId, state: state(runId), status: 'ended', version: 0, journal: [] })
    }
    const forgotten = await forget({ runs }, { labels: { subject: 'u1' } })
    expect(forgotten.runs).toHaveLength(1_002)
    expect(forgotten.approvals).toEqual([])
    expect((await runs.list({ limit: 10 })).items).toEqual([])
  })
})
