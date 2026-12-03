// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV13 to FR-GOV16 (ADR 0017, section 6): the audited agent, the audited desk, the
// fail-closed sink and the content of entries.
import {
  type Agent,
  type AgentEvent,
  type ApprovalAnswer,
  type Clock,
  defineAgent,
  LugosError,
  type Middleware,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import {
  askTool,
  createApprovals,
  type DurableDesk,
  memoryApprovalStore,
  memoryRunStore,
} from '@lugos/hitl'
import { fakeModel, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { type AuditEntry, audited, auditedAgent, auditedDesk } from '../../src/index.ts'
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

/** A sink that keeps each entry, or throws `outage` for the entries `refuse` picks. */
function recordingSink(refuse: (entry: AuditEntry) => boolean = () => false) {
  const entries: AuditEntry[] = []
  const outage = new Error('sink down')
  const sink = (entry: AuditEntry) => {
    if (refuse(entry)) throw outage
    entries.push(entry)
  }
  return { entries, sink, outage }
}

/** A `beforeTool` hook that denies every call of `wipe`, with `reason`. */
const denyWipe = (reason: string): Middleware => ({
  beforeTool: (_ctx, call) =>
    call.name === 'wipe' ? { kind: 'deny', reason } : { kind: 'proceed' },
})

/** A tool the hook denies: it needs no approval. */
const wipe: Tool = { ...writeTool('wipe'), needsApproval: false }

const agentOf = (
  script: readonly (readonly ModelStreamPart[])[],
  clock: Clock,
  prefix: string,
  tools: readonly Tool[] = [writeTool('send'), wipe],
  reason = 'R-hook',
) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel(script),
    tools,
    middleware: [denyWipe(reason)],
    budget: { maxSteps: 4 },
    clock,
    ids: sequentialIds(prefix),
  })

/** A durable desk over managed memory stores. */
function deskWorld(clock: Clock) {
  const runs = memoryRunStore({ clock })
  const approvals = memoryApprovalStore({ clock })
  const desk = createApprovals({
    store: approvals,
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
  })
  return { runs, approvals, desk }
}

/** `inner`, recording in `pulls` how many entries the sink held when its run was first pulled. */
function firstPullRecorded<Output>(
  inner: Agent<unknown, Output>,
  entries: readonly AuditEntry[],
  pulls: number[],
): Agent<unknown, Output> {
  return {
    name: inner.name,
    run(input, options) {
      const handle = inner.run(input, options)
      return {
        get result() {
          return handle.result
        },
        [Symbol.asyncIterator]() {
          const iterator = handle[Symbol.asyncIterator]()
          let pulled = false
          return {
            next() {
              if (!pulled) pulls.push(entries.length)
              pulled = true
              return iterator.next()
            },
          }
        },
      }
    },
  }
}

const AT = 7_000
const auditClock = { now: () => AT }

describe('the audited agent and the audited desk', () => {
  it("FR-GOV13: given an audited agent with a write tool needing approval and a beforeTool hook denying a second tool, resumed twice through an inner agent that records its first pull, and a second agent whose model fails, when they run, then each auditable event gives one entry in event order, a resume's run.started and approval.applied come before the first pull, and the failed run ends with run.ended error and the error's code", async () => {
    const clock = movableClock(1_000)
    const { entries, sink } = recordingSink()
    const audit = { sink, clock: auditClock, actor: 'u0' }
    const first = auditedAgent(agentOf([callTurn(['send', 'wipe'])], clock, 'a-'), audit)

    const events = await collect(first.run('Send it.'))

    const [interrupt] = interruptsIn(events)
    if (interrupt === undefined) return expect.fail('not interrupted')
    const { runId } = interrupt.state
    const { requestId } = interrupt.request
    const who = { at: AT, actor: 'u0', agent: 'assistant', runId }
    expect(entries).toEqual([
      { type: 'run.started', ...who, resumed: false },
      { type: 'hook.decision', ...who, hook: 'beforeTool', outcome: 'deny' },
      {
        type: 'approval.raised',
        ...who,
        requestId,
        callId: 'call-1',
        toolName: 'send',
        effect: 'write',
      },
      { type: 'run.ended', ...who, outcome: 'interrupted' },
    ])
    const order = events.flatMap((event) =>
      event.type === 'decision'
        ? ['hook.decision']
        : event.type === 'interrupt'
          ? ['approval.raised']
          : [],
    )
    expect(entries.slice(1, 3).map(({ type }) => type)).toEqual(order)

    const answers: readonly [ApprovalAnswer, string][] = [
      [{ answer: 'approved', input: { to: 'edited' } }, 'edited'],
      [{ answer: 'denied', reason: 'R-7' }, 'denied'],
    ]
    for (const [index, [answer, outcome]] of answers.entries()) {
      entries.length = 0
      const pulls: number[] = []
      const inner = agentOf([textTurn('Done.')], clock, `r${index}-`)
      const resumed = auditedAgent(firstPullRecorded(inner, entries, pulls), audit)
      const result = await resumed.run(undefined, {
        resume: interrupt.state,
        approvals: { [requestId]: answer },
      }).result
      expect(result.stopReason).toBe('end')
      expect(pulls).toEqual([2])
      expect(entries.slice(0, 2)).toEqual([
        { type: 'run.started', ...who, resumed: true },
        {
          type: 'approval.applied',
          ...who,
          requestId,
          callId: 'call-1',
          toolName: 'send',
          effect: 'write',
          outcome,
        },
      ])
      expect(entries.at(-1)).toEqual({ type: 'run.ended', ...who, outcome: 'end' })
      expect(entries.filter(({ type }) => type === 'run.started')).toHaveLength(1)
    }

    entries.length = 0
    const broken: ModelStreamPart = { type: 'error', error: new LugosError('overloaded', 'busy') }
    const failing = auditedAgent(agentOf([[broken]], clock, 'f-'), audit)
    const failed = await collect(failing.run('Hi.'))
    const last = failed.at(-1)
    if (last?.type !== 'run.error') return expect.fail('the run did not fail')
    expect(last.error.code).toBeDefined()
    expect(entries.at(-1)).toMatchObject({
      type: 'run.ended',
      outcome: 'error',
      code: last.error.code,
    })
    expect(entries.every(({ at }) => at === AT)).toBe(true)
  })

  it('FR-GOV14: given an audited durable desk, requests p and q recorded by u0, e past its expiry and an elicitation recorded by u1, when they are answered, refused, resumed and released, then the sink receives approval.requested, approval.answered for every answer refused or not, resume.refused, run.claimed and run.released in call order, and the desk returns what the unwrapped desk returns', async () => {
    const { entries, sink } = recordingSink()
    const audited1 = await deskSession((desk) => auditedDesk(desk, { sink, clock: auditClock }))
    const plain = await deskSession((desk) => desk)

    expect(JSON.parse(JSON.stringify(audited1.results))).toEqual(
      JSON.parse(JSON.stringify(plain.results)),
    )
    expect(typeof audited1.desk.durableRun).toBe('function')
    expectTypeOf(audited1.desk).toEqualTypeOf<DurableDesk>()
    expect(
      entries.map(({ type, outcome, actor, code }) => ({ type, outcome, actor, code })),
    ).toEqual([
      ...['u0', 'u0', 'u0', 'u1'].map((actor) => ({
        type: 'approval.requested',
        outcome: 'ok',
        actor,
        code: undefined,
      })),
      ...[
        ['approved', 'u1'],
        ['conflict', 'u2'],
        ['expired', 'u1'],
        ['forbidden', 'u2'],
        ['invalid', 'u1'],
        ['missing', 'u1'],
      ].map(([outcome, actor]) => ({ type: 'approval.answered', outcome, actor, code: undefined })),
      { type: 'resume.refused', outcome: undefined, actor: undefined, code: 'pending' },
      { type: 'approval.answered', outcome: 'approved', actor: 'u1', code: undefined },
      { type: 'approval.answered', outcome: 'denied', actor: 'u1', code: 'decline' },
      { type: 'run.claimed', outcome: undefined, actor: undefined, code: undefined },
      { type: 'run.released', outcome: undefined, actor: undefined, code: undefined },
    ])
    const runIds = entries.filter(({ type }) => type.startsWith('r')).map(({ runId }) => runId)
    expect(runIds).toEqual([audited1.runId, audited1.runId, audited1.runId])
  })

  it('FR-GOV15: given sinks that reject on (a) a resume’s approval.applied under a durable desk, (b) a durable run’s hook.decision, (c) run.claimed and (d) approval.answered, and then a sink that resolves after a delay, when each is audited, then (a) the inner run is never pulled and ends audit_failed, (b) the inner run is aborted and drained, (c) and (d) reject with audit_failed, the claim released and the answer kept, and no event is yielded before its entry is accepted', async () => {
    // (a) A resume refused before its first pull: nothing runs, and the claim can be released.
    const clock = movableClock(1_000)
    const world = deskWorld(clock)
    const executed: unknown[] = []
    const tools = [writeTool('send', executed), wipe]
    const asked = interruptsIn(
      await collect(
        agentOf([callTurn(['send'])], clock, 'a-', tools).run('Send.', {
          durable: world.desk.durableRun(),
        }),
      ),
    )
    await world.desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
    const [interrupt] = asked
    if (interrupt === undefined) return expect.fail('not interrupted')
    const { runId } = interrupt.state
    await world.desk.answer(interrupt.request.requestId, { actor: 'ana', answer: 'approved' })
    const ready = await world.desk.resumeOptions(runId)
    if (!ready.ready) return expect.fail('not ready')
    const a = recordingSink((entry) => entry.type === 'approval.applied')
    const pulls: number[] = []
    const inner = firstPullRecorded(
      agentOf([textTurn('Done.')], clock, 'b-', tools),
      a.entries,
      pulls,
    )
    const handle = auditedAgent(inner, { sink: a.sink, clock }).run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
      durable: ready.durable,
    })
    const outer = await collect(handle)
    expect(outer).toEqual([
      { type: 'run.started', runId, agent: 'assistant' },
      { type: 'run.error', error: expect.objectContaining({ code: 'audit_failed' }) },
    ])
    expect((await handle.result).error?.code).toBe('audit_failed')
    expect(pulls).toEqual([])
    expect(executed).toEqual([])
    await world.desk.release(runId, ready.version)
    expect(await world.desk.resumeOptions(runId)).toMatchObject({ ready: true })

    // (b) A hook decision refused during a durable run: the inner run is aborted and drained.
    const b = deskWorld(clock)
    const refusing = recordingSink((entry) => entry.type === 'hook.decision')
    const run = auditedAgent(agentOf([callTurn(['wipe']), textTurn('Done.')], clock, 'c-'), {
      sink: refusing.sink,
      clock,
    }).run('Wipe.', { durable: b.desk.durableRun() })
    const yielded = await collect(run)
    const started = yielded[0]
    if (started?.type !== 'run.started') return expect.fail('no run.started')
    expect(yielded.map(({ type }) => type)).not.toContain('decision')
    expect(yielded.map(({ type }) => type)).not.toContain('tool.result')
    expect(yielded.at(-1)).toMatchObject({ type: 'run.error', error: { code: 'audit_failed' } })
    expect(await b.runs.load(started.runId)).toMatchObject({
      status: 'ended',
      end: { stopReason: 'aborted' },
    })

    // (c) and (d): the desk's claim is released, the answer stands.
    const c = deskWorld(clock)
    const second = interruptsIn(
      await collect(
        agentOf([callTurn(['send'])], clock, 'd-').run('Send.', { durable: c.desk.durableRun() }),
      ),
    )
    const [request] = second
    if (request === undefined) return expect.fail('not interrupted')
    const claimRefused = recordingSink((entry) => entry.type === 'run.claimed')
    const answerRefused = recordingSink((entry) => entry.type === 'approval.answered')
    const claiming = auditedDesk(c.desk, { sink: claimRefused.sink, clock })
    const answering = auditedDesk(c.desk, { sink: answerRefused.sink, clock })
    await claiming.record(second, { assignees: ['ana'], ttlMs: DAY })
    const { requestId } = request.request
    const answer = await answering
      .answer(requestId, { actor: 'ana', answer: 'approved' })
      .catch((error: unknown) => error)
    expect(answer).toMatchObject({ code: 'audit_failed', cause: answerRefused.outage })
    expect(answer).toBeInstanceOf(LugosError)
    expect(await c.desk.get(requestId)).toMatchObject({ status: 'approved', answeredBy: 'ana' })
    const claim = await claiming.resumeOptions(request.state.runId).catch((error: unknown) => error)
    expect(claim).toMatchObject({ code: 'audit_failed', cause: claimRefused.outage })
    expect(claim).toBeInstanceOf(LugosError)
    expect(await c.desk.resumeOptions(request.state.runId)).toMatchObject({ ready: true })

    // A slow sink: no event is yielded before the sink accepted its entry.
    const accepted: AuditEntry[] = []
    const slow = auditedAgent(agentOf([callTurn(['send', 'wipe'])], clock, 'e-'), {
      sink: async (entry) => {
        await new Promise((resolve) => setTimeout(resolve, 1))
        accepted.push(entry)
      },
      clock,
    })
    const auditable = new Set(['run.started', 'decision', 'interrupt', 'run.finished', 'run.error'])
    let seen = 0
    for await (const event of slow.run('Send it.')) {
      if (auditable.has(event.type)) seen += 1
      expect(accepted).toHaveLength(seen)
    }
    expect(seen).toBe(4)
  })

  it('FR-GOV16: given a scripted run and desk session giving every entry type, with canaries in the input, tool inputs, an edited input, an elicitation and its answer, the reasons and the output, when the entries are collected, then each is JSON-safe with strings, numbers and booleans only, none holds a canary by default, and with content entry exactly the reasons appear, in reason', async () => {
    const quiet = await fullSession('none')
    expect(new Set(quiet.map(({ type }) => type))).toEqual(
      new Set([
        'run.started',
        'approval.applied',
        'hook.decision',
        'approval.raised',
        'run.ended',
        'approval.requested',
        'approval.answered',
        'run.claimed',
        'resume.refused',
        'run.released',
        'store.deleted',
        'store.pruned',
      ]),
    )
    for (const entry of quiet) {
      expect(JSON.parse(JSON.stringify(entry))).toEqual(entry)
      for (const value of Object.values(entry)) {
        expect(['string', 'number', 'boolean']).toContain(typeof value)
      }
    }
    expect(JSON.stringify(quiet)).not.toContain('CANARY')

    const told = await fullSession('entry')
    const reasons = new Set<string>()
    for (const { reason, ...rest } of told) {
      expect(JSON.stringify(rest)).not.toContain('CANARY')
      if (reason?.startsWith('CANARY')) reasons.add(reason)
    }
    expect([...reasons].sort()).toEqual(['CANARY-HOOK', 'CANARY-REASON'])
    expect(told.filter(({ reason }) => reason !== undefined).length).toBeGreaterThan(0)
  })
})

/**
 * FR-GOV14's session on a durable desk, through `wrap`: requests p and q recorded by u0, e by u0
 * with a short expiry, an elicitation by u1; then answers, a refused resume, the last answers, a
 * claim and its release. Returns every value the desk returned.
 */
async function deskSession<Desk extends DurableDesk>(wrap: (desk: DurableDesk) => Desk) {
  const clock = movableClock(1_000)
  const world = deskWorld(clock)
  const desk = wrap(world.desk)
  const form = { type: 'object', properties: { answer: { type: 'string' } } }
  const reply: readonly ModelStreamPart[] = [
    ...['p', 'q', 'e'].map((name) => ({
      type: 'tool-call' as const,
      callId: `call-${name}`,
      name,
      input: '{}',
    })),
    {
      type: 'tool-call',
      callId: 'call-ask',
      name: 'ask',
      input: JSON.stringify({ message: 'Which one?', requestedSchema: form }),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls' } },
  ]
  const tools = [writeTool('p'), writeTool('q'), writeTool('e'), askTool()]
  const agent = agentOf([reply], clock, 'run-', tools)
  const asked = interruptsIn(await collect(agent.run('Do it.', { durable: desk.durableRun() })))
  const byCall = (name: string) => {
    const found = asked.filter(({ request }) => request.call?.name === name)
    return { events: found, id: String(found[0]?.request.requestId) }
  }
  const [p, q, e, ask] = ['p', 'q', 'e', 'ask'].map(byCall)
  if (p === undefined || q === undefined || e === undefined || ask === undefined) {
    return expect.fail('missing requests')
  }
  const runId = String(asked[0]?.state.runId)
  const results: unknown[] = [
    await desk.record([...p.events, ...q.events], {
      assignees: ['u1', 'u2'],
      ttlMs: DAY,
      asker: 'u0',
    }),
    await desk.record(e.events, { assignees: ['u1'], ttlMs: 10, asker: 'u0' }),
    await desk.record(ask.events, { assignees: [], ttlMs: DAY, asker: 'u1' }),
  ]
  clock.set(2_000)
  results.push(
    await desk.answer(p.id, { actor: 'u1', answer: 'approved' }),
    await desk.answer(p.id, { actor: 'u2', answer: 'denied' }),
    await desk.answer(e.id, { actor: 'u1', answer: 'approved' }),
    await desk.answer(ask.id, { actor: 'u2', answer: 'approved', content: { answer: 'x' } }),
    await desk.answer(q.id, { actor: 'u1', answer: 'denied', action: 'cancel' }),
    await desk.answer('unknown', { actor: 'u1', answer: 'approved' }),
    await desk.resumeOptions(runId),
    await desk.answer(q.id, { actor: 'u1', answer: 'approved' }),
    await desk.answer(ask.id, { actor: 'u1', answer: 'denied', action: 'decline' }),
  )
  const ready = await desk.resumeOptions(runId)
  if (!ready.ready) return expect.fail(`not ready: ${JSON.stringify(ready)}`)
  results.push(ready, await desk.release(runId, ready.version))
  return { desk, results, runId }
}

/**
 * FR-GOV16's session: a run that a hook denies once and that asks three requests, recorded,
 * refused, answered, claimed, released and resumed through audited wrappers, then an audited
 * store's delete and prune; canaries everywhere content may be.
 */
async function fullSession(content: 'none' | 'entry'): Promise<AuditEntry[]> {
  const clock = movableClock(1_000)
  const entries: AuditEntry[] = []
  const audit = {
    sink: (entry: AuditEntry) => void entries.push(entry),
    clock,
    actor: 'u0',
    tenant: 'A',
    content,
  }
  const world = deskWorld(clock)
  const desk = auditedDesk(world.desk, audit)
  const tools = [writeTool('send'), writeTool('post'), wipe, askTool()]
  const form = { type: 'object', properties: { answer: { type: 'string' } } }
  const input = JSON.stringify({ text: 'CANARY-TOOL' })
  const reply: readonly ModelStreamPart[] = [
    ...['send', 'post', 'wipe'].map((name) => ({
      type: 'tool-call' as const,
      callId: `call-${name}`,
      name,
      input,
    })),
    {
      type: 'tool-call',
      callId: 'call-ask',
      name: 'ask',
      input: JSON.stringify({ message: 'CANARY-ASK', requestedSchema: form }),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls' } },
  ]
  const run = (script: readonly (readonly ModelStreamPart[])[], prefix: string) =>
    auditedAgent(agentOf(script, clock, prefix, tools, 'CANARY-HOOK'), audit)
  const asked = interruptsIn(
    await collect(run([reply], 'a-').run('CANARY-INPUT', { durable: desk.durableRun() })),
  )
  await desk.record(asked, { assignees: ['u1'], ttlMs: DAY, asker: 'u1' })
  const id = (name: string) =>
    String(asked.find(({ request }) => request.call?.name === name)?.request.requestId)
  const runId = String(asked[0]?.state.runId)
  await desk.resumeOptions(runId)
  await desk.answer(id('send'), {
    actor: 'u1',
    answer: 'approved',
    input: { text: 'CANARY-EDIT' },
  })
  await desk.answer(id('post'), { actor: 'u1', answer: 'denied', reason: 'CANARY-REASON' })
  await desk.answer(id('ask'), {
    actor: 'u1',
    answer: 'approved',
    content: { answer: 'CANARY-CONTENT' },
  })
  const claimed = await desk.resumeOptions(runId)
  if (!claimed.ready) return expect.fail('not ready')
  await desk.release(runId, claimed.version)
  const ready = await desk.resumeOptions(runId)
  if (!ready.ready) return expect.fail('not ready again')
  const resumed: AgentEvent[] = await collect(
    run([textTurn('CANARY-OUTPUT')], 'b-').run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
      durable: ready.durable,
    }),
  )
  expect(resumed.at(-1)).toMatchObject({ type: 'run.finished', output: 'CANARY-OUTPUT' })
  const store = audited(memoryConversationStore({ clock }), audit)
  await store.append('c', { runId, input: 'CANARY-INPUT', output: 'CANARY-OUTPUT' })
  await store.delete('c')
  await store.prune({ before: 2_000 })
  return entries
}
