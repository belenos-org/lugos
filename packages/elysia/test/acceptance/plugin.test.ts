// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Elysia plugin (ADR 0006, section 5): FR-EL1 to FR-EL7, through the package's entry point,
// in process with `app.handle`. Each criterion names its seam: the official client, or raw
// requests for what that client refuses to send.
import { buildResumeArray } from '@ag-ui/client'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'
import { lugos } from '../../src/index.ts'
import {
  type App,
  clientFor,
  newRunBody,
  ORIGIN,
  rawRequest,
  resumeBody,
  typesOf,
} from '../support/client.ts'
import {
  approvalTool,
  type Ctx,
  DAY,
  FUTURE,
  framesOf,
  hangingModel,
  harness,
  latch,
  type Ran,
  resolved,
  textTurn,
  toolResultsSeen,
  toolTurn,
} from '../support/runs.ts'

/** Lets pending promise jobs and timers run, so that what was going to start has started. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

/** Waits until `condition` holds, a few event-loop turns at most. */
async function until(condition: () => boolean) {
  for (let turn = 0; turn < 200 && !condition(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  expect(condition()).toBe(true)
}

const queueOf = (app: App, actor?: string) =>
  app.handle(
    new Request(`${ORIGIN}/approvals`, {
      headers: actor === undefined ? {} : { 'x-actor': actor },
    }),
  )

describe('FR-EL1', () => {
  it('FR-EL1: given an Elysia app using lugos({ agents: { reader }, start }) with a scripted agent under the suite-wide denyNetwork, when the client runs reader on Bun and on Node, then the subscriber receives every event from RUN_STARTED to RUN_FINISHED with outcome success, the assistant message equals the scripted text and denyNetwork records 0 attempts', async () => {
    const network = denyNetwork()
    try {
      const reader = defineAgent({
        name: 'reader',
        model: fakeModel([textTurn('Hello ', 'there.')]),
        budget: { maxSteps: 2 },
        clock: fixedClock(0),
        ids: sequentialIds('lugos-'),
      })
      const app = new Elysia().use(lugos({ agents: { reader }, start: () => ({ input: 'Hi' }) }))
      const client = clientFor(app, 'reader')

      const events = await client.run({ runId: 'r1' })

      expect(typesOf(events)).toEqual([
        'RUN_STARTED',
        'STEP_STARTED',
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
        'CUSTOM',
        'STEP_FINISHED',
        'RUN_FINISHED',
      ])
      expect(events.at(-1)).toMatchObject({ runId: 'r1', outcome: { type: 'success' } })
      const assistant = client.agent.messages.filter((message) => message.role === 'assistant')
      expect(assistant.map((message) => message.content)).toEqual(['Hello there.'])
      expect(network.attempts).toEqual([])
    } finally {
      network.restore()
    }
  })
})

describe('FR-EL2', () => {
  it('FR-EL2: given through the plugin a new run streaming until aborted, the same run raw, a raw resumed run whose approved tool waits on a latch and a new run interrupting while assign waits on a latch, when the client aborts, the reader cancels the body, the resumed request aborts after the tool started and the interrupting request aborts, then the new runs stop with no later model or tool call, the resumed run completes its tool once, makes its next model call and ends, and the interrupt is stored pending', async () => {
    // (a) The official client, whose request the server sees aborted.
    const a = harness()
    const hangA = hangingModel()
    a.queue.push(hangA.model)
    const controller = new AbortController()
    const client = clientFor(a.app, 'writer', { signal: controller.signal })
    const running = client.run({ runId: 'r-a' })
    await hangA.waiting
    controller.abort()
    await running
    await settle()
    expect(hangA.signals.map((signal) => signal.aborted)).toEqual([true])
    expect(a.log.started).toEqual([])

    // (b) A raw request whose reader cancels the response body.
    const b = harness()
    const hangB = hangingModel()
    b.queue.push(hangB.model)
    const response = await b.app.handle(rawRequest('/agents/writer/runs', newRunBody('r-b')))
    const reader = response.body?.getReader()
    const reading = (async () => {
      let done = reader === undefined
      while (!done) done = (await reader?.read())?.done ?? true
    })()
    await hangB.waiting
    await reader?.cancel()
    await reading
    await settle()
    expect(hangB.signals.map((signal) => signal.aborted)).toEqual([true])
    expect(b.log.started).toEqual([])

    // (c) A raw resume whose request aborts while the approved tool runs.
    const gate = latch()
    const c = harness({ wait: gate.promise })
    c.next(toolTurn(['publish']))
    const [interrupt] = (await c.newRun('r-c1')).interrupts
    const resumed = c.next(textTurn('Published.'))
    const aborter = new AbortController()
    const resumedResponse = await c.resume([resolved(interrupt?.id ?? '')], {
      runId: 'r-c2',
      signal: aborter.signal,
    })
    const body = resumedResponse.text()
    await until(() => c.log.started.length === 1)
    aborter.abort()
    gate.open()
    const frames = (await framesOf(new Response(await body))).frames
    expect(c.log.ran).toEqual([
      { name: 'publish', input: { text: 'draft' }, marker: 'resumed', aborted: false },
    ])
    expect(resumed.requests.map((request) => request.signal.aborted)).toEqual([false])
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })

    // (d) A new run that interrupts; its request aborts while `assign` waits.
    const d = harness({ tools: ['publish', 'archive'] })
    const assigning = latch()
    const assigned = latch()
    d.policy.assign = async () => {
      assigning.open()
      await assigned.promise
      return { assignees: ['editor'], ttlMs: DAY }
    }
    d.next(toolTurn(['publish', 'archive']))
    const stopper = new AbortController()
    const interrupting = await d.app.handle(
      rawRequest('/agents/writer/runs', newRunBody('r-d'), {
        signal: stopper.signal,
        actor: 'author',
      }),
    )
    const drained = interrupting.text().catch(() => '')
    await assigning.promise
    stopper.abort()
    assigned.open()
    await drained
    await settle()
    expect(d.records().map((record) => [record.toolName, record.status])).toEqual([
      ['publish', 'pending'],
      ['archive', 'pending'],
    ])
  })
})

describe('FR-EL3', () => {
  it('FR-EL3: given a write tool needing approval, approvals with a memory store, a clock at 2200-01-01, assign to editor with a time to live, canAnswer true for editor, and a start returning a per-run model and a context marker when resuming, when the client runs it, then again with a new runId and the buildResumeArray entries approving an edited input as editor, then the interrupt has the requestId and the record expiresAt in ISO 8601, the second run has the new runId and the first lugos runId, uses the per-run model and the marker, runs the tool once with the edited input, ends with success, and the record is edited by editor', async () => {
    const h = harness()
    h.next(toolTurn(['publish'], { text: 'draft' }))
    const client = clientFor(h.app, 'writer', { headers: { 'x-actor': 'editor' } })

    const first = await client.run({ runId: 'r1' })
    const [record] = h.records()
    expect(h.records()).toHaveLength(1)
    expect(first.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: {
        type: 'interrupt',
        interrupts: [
          { id: record?.requestId, expiresAt: new Date(record?.expiresAt ?? 0).toISOString() },
        ],
      },
    })
    expect(record?.expiresAt).toBe(FUTURE + DAY)

    const perRun = h.next(textTurn('Published.'))
    const edited = { text: 'edited summary' }
    const second = await client.run({
      runId: 'r2',
      resume: buildResumeArray(client.agent.pendingInterrupts, {
        [record?.requestId ?? '']: {
          status: 'resolved',
          payload: { answer: 'approved', input: edited },
        },
      }),
    })

    expect(second[0]).toMatchObject({
      type: 'RUN_STARTED',
      runId: 'r2',
      metadata: { lugos: { runId: record?.runId } },
    })
    expect(first[0]).toMatchObject({ metadata: { lugos: { runId: record?.runId } } })
    expect(perRun.requests).toHaveLength(1)
    expect(h.log.ran).toEqual([
      { name: 'publish', input: edited, marker: 'resumed', aborted: false },
    ])
    expect(second.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
    expect(await h.desk.get(record?.requestId ?? '')).toMatchObject({
      status: 'edited',
      answeredBy: 'editor',
      editedInput: edited,
    })
  })
})

describe('FR-EL4', () => {
  it('FR-EL4: given an interrupted run with two requests, when raw resumes come from an unauthenticated caller naming an unknown id, name an unknown id, mix two runs, carry an invalid payload, come from an actor whom canAnswer refuses for one entry, answers yes, throws, or allows to approve but not to edit while one entry edits, meet a start returning 429, then a valid one, then they get 401, 404, 400, 400, 403, 403, 500, 403 and 429 with both records pending and no tool run, and the valid resume runs the tools and ends with success', async () => {
    const h = harness({ tools: ['publish', 'archive'] })
    h.next(toolTurn(['publish', 'archive']))
    const [p, q] = (await h.newRun('r1')).interrupts.map((interrupt) => interrupt.id)
    h.next(toolTurn(['publish']))
    const [o] = (await h.newRun('r2')).interrupts.map((interrupt) => interrupt.id)
    const both = [resolved(p ?? ''), resolved(q ?? '')]

    const statuses: number[] = []
    const resumeStarts = () => h.starts.filter((resuming) => resuming).length
    const refused = async (response: Response, starts = 0) => {
      statuses.push(response.status)
      expect(resumeStarts()).toBe(starts)
      expect(response.headers.get('content-type')).not.toBe('text/event-stream')
      const stored = await Promise.all([p, q].map((id) => h.desk.get(id ?? '')))
      expect(stored.map((record) => record?.status)).toEqual(['pending', 'pending'])
      expect(h.log.started).toEqual([])
    }

    await refused(await h.resume([resolved('unknown')], { actor: null }))
    await refused(await h.resume([resolved('unknown')]))
    await refused(await h.resume([resolved(p ?? ''), resolved(o ?? '')]))
    await refused(await h.resume([resolved(p ?? '', { answer: 'maybe' }), resolved(q ?? '')]))
    h.policy.canAnswer = (_actor, record) => record.requestId !== q
    await refused(await h.resume(both))
    h.policy.canAnswer = () => 'yes'
    await refused(await h.resume(both))
    h.policy.canAnswer = () => {
      throw new Error('the policy service is down')
    }
    await refused(await h.resume(both))
    h.policy.canAnswer = (_actor, _record, answer) =>
      answer.answer === 'approved' && answer.input === undefined
    await refused(
      await h.resume([resolved(p ?? '', { answer: 'approved', input: {} }), resolved(q ?? '')]),
    )
    h.policy.canAnswer = (actor) => actor === 'editor'
    h.policy.refuseResume = new Response(null, { status: 429 })
    await refused(await h.resume(both), 1)
    expect(statuses).toEqual([401, 404, 400, 400, 403, 403, 500, 403, 429])

    delete h.policy.refuseResume
    h.next(textTurn('Done.'))
    const { frames } = await framesOf(await h.resume(both))
    expect(h.log.ran.map((ran) => ran.name)).toEqual(['publish', 'archive'])
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
  })
})

describe('FR-EL5', () => {
  it('FR-EL5: given interrupted runs with two requests and with one, and a second store holding a record whose run state is missing, when raw resumes answer one of two, answer twice concurrently, answer differently, cancel, answer after the time to live, post to another agent’s route then to the run’s own, answer the record without a run state, and a new-run body repeats the AG-UI and lugos run ids, then the partial resume lists only the unanswered request, one concurrent resume streams and the other gets 409 with each tool run once, the different answer gets 409, the cancelled and late runs give the model cancelled and expired, the other agent’s route gets 404 writing nothing with no tool run and the own route then runs the tool once, the missing run state gets 404, and the forged body starts a new lugos run leaving the records unchanged', async () => {
    const h = harness({ tools: ['publish', 'archive'], rival: true })
    h.next(toolTurn(['publish', 'archive']))
    const a = await h.newRun('agui-a')
    const [p, q] = a.interrupts.map((interrupt) => interrupt.id)

    // A partial resume re-emits the interrupt for the request still pending; nothing runs.
    const partial = await framesOf(await h.resume([resolved(p ?? '')], { runId: 'agui-a2' }))
    expect(partial.finished).toMatchObject({ outcome: { type: 'interrupt' } })
    expect(partial.interrupts.map((interrupt) => interrupt.id)).toEqual([q])
    const pendingQ = await h.desk.get(q ?? '')
    expect(partial.finished).toMatchObject({
      outcome: {
        interrupts: [{ id: q, expiresAt: new Date(pendingQ?.expiresAt ?? 0).toISOString() }],
      },
    })
    expect(partial.frames[0]).toMatchObject({
      type: 'RUN_STARTED',
      runId: 'agui-a2',
      metadata: { lugos: { runId: a.lugosRunId } },
    })
    expect(h.log.started).toEqual([])

    // Two concurrent identical answers: one run, one 409.
    const models = [h.next(textTurn('Done.')), h.next(textTurn('Done.'))]
    const concurrent = await Promise.all([
      h.resume([resolved(q ?? '')], { runId: 'agui-c1' }),
      h.resume([resolved(q ?? '')], { runId: 'agui-c2' }),
    ])
    h.queue.splice(0)
    expect(concurrent.map((response) => response.status).sort()).toEqual([200, 409])
    const streamed = concurrent.find((response) => response.status === 200)
    const won = await framesOf(streamed ?? new Response(''))
    expect(won.frames.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
    expect(h.log.ran.map((ran) => ran.name)).toEqual(['publish', 'archive'])
    expect(models.filter((model) => model.requests.length > 0)).toHaveLength(1)

    // A different answer to an answered request.
    const different = await h.resume([resolved(q ?? '', { answer: 'denied', reason: 'No.' })])
    expect(different.status).toBe(409)

    // Cancelled: the model receives a denied result whose message is `cancelled`.
    h.next(toolTurn(['publish']))
    const [b] = (await h.newRun('agui-b')).interrupts.map((interrupt) => interrupt.id)
    const afterCancel = h.next(textTurn('Understood.'))
    const cancelled = await framesOf(
      await h.resume([{ interruptId: b ?? '', status: 'cancelled' }]),
    )
    expect(cancelled.frames.at(-1)).toMatchObject({ outcome: { type: 'success' } })
    expect(toolResultsSeen(afterCancel)['call-publish']).toEqual({
      kind: 'denied',
      output: { code: 'denied', message: 'cancelled' },
    })

    // Late: past the time to live, the run resumes as denied with the reason `expired`.
    h.next(toolTurn(['publish']))
    const [c] = (await h.newRun('agui-c')).interrupts.map((interrupt) => interrupt.id)
    h.clock.set(FUTURE + DAY + 1)
    const afterExpiry = h.next(textTurn('Too late.'))
    const late = await framesOf(await h.resume([resolved(c ?? '')]))
    expect(late.frames.at(-1)).toMatchObject({ outcome: { type: 'success' } })
    expect(toolResultsSeen(afterExpiry)['call-publish']).toEqual({
      kind: 'denied',
      output: { code: 'denied', message: 'expired' },
    })
    expect(h.log.ran.map((ran) => ran.name)).toEqual(['publish', 'archive'])

    // Another agent's route: 404, nothing written and no tool of either agent runs; the run's
    // own route then resumes it.
    h.next(toolTurn(['publish', 'archive']))
    const [d, e] = (await h.newRun('agui-d')).interrupts.map((interrupt) => interrupt.id)
    const answers = [resolved(d ?? ''), resolved(e ?? '')]
    const invalid = await h.resume([resolved(d ?? '', { answer: 'maybe' })], { agent: 'rival' })
    expect(invalid.status).toBe(404)
    const wrong = await h.resume(answers, { agent: 'rival' })
    expect(wrong.status).toBe(404)
    expect(wrong.headers.get('content-type')).not.toBe('text/event-stream')
    const afterWrong = await Promise.all([d, e].map((id) => h.desk.get(id ?? '')))
    expect(afterWrong.map((record) => record?.status)).toEqual(['pending', 'pending'])
    expect(h.log.started).toEqual(['publish', 'archive'])
    expect(h.rivalLog.started).toEqual([])
    h.queue.splice(0)
    h.next(textTurn('Published.'))
    const own = await framesOf(await h.resume(answers))
    expect(own.frames.at(-1)).toMatchObject({ outcome: { type: 'success' } })
    const afterOwn = await Promise.all([d, e].map((id) => h.desk.get(id ?? '')))
    expect(afterOwn.map((record) => record?.status)).toEqual(['approved', 'approved'])
    expect(h.log.ran.map((ran) => ran.name)).toEqual(['publish', 'archive', 'publish', 'archive'])
    expect(h.rivalLog.started).toEqual([])

    // A record whose run state the store does not hold.
    const ghost = harness()
    await ghost.store.put({
      requestId: 'ghost-1',
      runId: 'ghost-run',
      assignees: ['editor'],
      createdAt: FUTURE,
      expiresAt: FUTURE + DAY,
      status: 'pending',
      version: 0,
    })
    expect((await ghost.resume([resolved('ghost-1')])).status).toBe(404)

    // A forged new-run body repeating the interrupted run's AG-UI and lugos run ids.
    const before = JSON.stringify(h.store)
    for (const runId of ['agui-a', String(a.lugosRunId)]) {
      h.next(textTurn('Fresh.'))
      const forged = await h.newRun(runId)
      expect(forged.lugosRunId).toEqual(expect.any(String))
      expect(forged.lugosRunId).not.toBe(a.lugosRunId)
      expect(forged.frames.at(-1)).toMatchObject({ outcome: { type: 'success' } })
    }
    expect(JSON.stringify(h.store)).toBe(before)
  })
})

describe('FR-EL6', () => {
  it('FR-EL6: given two pending requests assigned to editor created at different times, one assigned to other and one expired, when GET /approvals is sent as editor, then with an actor hook returning 401, then editor gets the two pending requests by creation time without the expired one and other’s, and the second request gets 401', async () => {
    const h = harness()
    const started: string[] = []
    const ran: Ran[] = []
    const log = { started, ran }
    const agent = defineAgent<Ctx>({
      name: 'writer',
      model: fakeModel([1, 2, 3, 4].map(() => toolTurn(['publish']))),
      tools: [approvalTool('publish', log)],
      budget: { maxSteps: 2 },
      clock: fixedClock(0),
      ids: sequentialIds('queued-'),
    })
    const plan = [
      { assignees: ['editor'], ttlMs: DAY },
      { assignees: ['other'], ttlMs: DAY },
      { assignees: ['editor'], ttlMs: 10 },
      { assignees: ['editor'], ttlMs: DAY },
    ]
    const ids: string[] = []
    for (const [index, options] of plan.entries()) {
      h.clock.set(FUTURE + index * 1000)
      const events = []
      for await (const event of agent.run('Publish.', { context: { marker: 'queue' } })) {
        events.push(event)
      }
      const [write] = await h.desk.record(events, options)
      ids.push(write?.record.requestId ?? '')
    }
    h.clock.set(FUTURE + 5000)

    const response = await queueOf(h.app, 'editor')
    expect(response.status).toBe(200)
    const queued: unknown = await response.json()
    expect(queued).toEqual([
      expect.objectContaining({ requestId: ids[0], createdAt: FUTURE, status: 'pending' }),
      expect.objectContaining({ requestId: ids[3], createdAt: FUTURE + 3000, status: 'pending' }),
    ])
    expect((await queueOf(h.app)).status).toBe(401)

    // A throwing actor hook or queue read gives the generic 500, never the thrown message.
    const sentinel = 'secret-sentinel-7f3a'
    const fail = () => {
      throw new Error(sentinel)
    }
    const hooks = {
      canAnswer: () => true,
      assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
    }
    const failing = [
      { desk: h.desk, actor: fail, ...hooks },
      { desk: { ...h.desk, queue: async () => fail() }, actor: () => 'editor', ...hooks },
    ]
    for (const approvals of failing) {
      const app = new Elysia().use(lugos({ agents: {}, start: () => ({}), approvals }))
      const refused = await queueOf(app, 'editor')
      expect(refused.status).toBe(500)
      expect(await refused.text()).not.toContain(sentinel)
    }
  })
})

describe('FR-EL7', () => {
  it('FR-EL7: given approvals missing actor, canAnswer or assign, two agents with the same name, and a plugin without approvals, when the plugin is built, the client runs an unknown agent, and raw requests ask for GET /approvals, send a resume and run an interrupting agent, then each missing hook and the shared name throw LugosConfigError naming them, the unknown agent gets 404 with no event, and without approvals the queue is 404, the resume 400 and the run ends with RUN_ERROR interrupt_not_recorded', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(FUTURE) })
    const actor = () => 'editor'
    const canAnswer = () => true
    const assign = () => ({ assignees: ['editor'], ttlMs: DAY })
    const start = () => ({ input: 'Go' })
    const builds = {
      actor: () =>
        lugos({
          agents: {},
          start,
          // @ts-expect-error approvals without `actor` are refused
          approvals: { desk, canAnswer, assign },
        }),
      canAnswer: () =>
        lugos({
          agents: {},
          start,
          // @ts-expect-error approvals without `canAnswer` are refused
          approvals: { desk, actor, assign },
        }),
      assign: () =>
        lugos({
          agents: {},
          start,
          // @ts-expect-error approvals without `assign` are refused
          approvals: { desk, actor, canAnswer },
        }),
    }
    for (const [hook, build] of Object.entries(builds)) {
      expect(build).toThrow(LugosConfigError)
      expect(build).toThrow(hook)
    }

    // Runs resume only on the route of the agent whose name the stored state records.
    const twin = () => defineAgent({ name: 'twin', model: fakeModel([]), budget: { maxSteps: 2 } })
    const shared = () => lugos({ agents: { first: twin(), second: twin() }, start })
    expect(shared).toThrow(LugosConfigError)
    expect(shared).toThrow("'twin'")

    const h = harness({ approvals: false })
    const unknown = clientFor(h.app, 'ghost')
    const attempt = await unknown.attempt({ runId: 'r1' })
    expect(unknown.statuses).toEqual([404])
    expect(attempt.failure).toBeInstanceOf(Error)
    expect(attempt.events).toEqual([])

    expect((await queueOf(h.app, 'editor')).status).toBe(404)
    const resume = await h.app.handle(
      rawRequest('/agents/writer/runs', resumeBody('r2', [resolved('lugos-2')]), {
        actor: 'editor',
      }),
    )
    expect(resume.status).toBe(400)
    h.next(toolTurn(['publish']))
    const { frames } = await h.newRun('r3')
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'interrupt_not_recorded' })
    expect(typesOf(frames)).not.toContain('RUN_FINISHED')
  })
})
