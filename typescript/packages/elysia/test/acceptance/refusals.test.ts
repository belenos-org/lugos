// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The plugin's own resume refusals reported through `approvals.onRefusal` (ADR 0020, section 5):
// FR-FU8 and FR-FU9, through the package's entry point, with raw requests served in process.
import { defineAgent, LugosConfigError, type ModelPort, type ModelStreamPart } from '@lugos/core'
import { type ApprovalDesk, askTool, createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'
import { type LugosApprovals, lugos } from '../../src/index.ts'
import { newRunBody, rawRequest, resumeBody } from '../support/client.ts'
import {
  ASK,
  approvalTool,
  type Ctx,
  callTurn,
  DAY,
  FUTURE,
  framesOf,
  latch,
  movableClock,
  type Ran,
  resolved,
  textTurn,
  toolTurn,
} from '../support/runs.ts'

type OnRefusal = NonNullable<LugosApprovals['onRefusal']>

/**
 * An app serving `writer` (approval tools `publish` and `archive`, and `ask`) and `rival`, with
 * a memory desk at 2200-01-01. The actor is the `x-actor` header, else 401; `canAnswer` allows
 * the editor; `policy` changes `canAnswer`, the `start` refusal on resume and the desk's answer
 * writes. `calls` counts the desk's answer and resume reads.
 */
function served(onRefusal?: OnRefusal) {
  const desk = createApprovals({ store: memoryApprovalStore(), clock: movableClock(FUTURE) })
  const log: { readonly started: string[]; readonly ran: Ran[] } = { started: [], ran: [] }
  const queue: ModelPort[] = []
  const calls = { answer: 0, resumeOptions: 0 }
  const policy: {
    canAnswer: LugosApprovals['canAnswer']
    refuseResume?: Response
    refuseWrites?: boolean
  } = { canAnswer: (actor) => actor === 'editor' }
  const agent = (name: string) =>
    defineAgent<Ctx>({
      name,
      model: fakeModel([]),
      tools: [approvalTool('publish', log), approvalTool('archive', log), askTool()],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(`${name}-`),
    })
  const watched: ApprovalDesk = {
    ...desk,
    answer: (requestId, input) => {
      calls.answer += 1
      return policy.refuseWrites
        ? Promise.resolve({ kind: 'invalid' as const })
        : desk.answer(requestId, input)
    },
    resumeOptions: (runId, options) => {
      calls.resumeOptions += 1
      return desk.resumeOptions(runId, options)
    },
  }
  const approvals: LugosApprovals = {
    desk: watched,
    actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
    canAnswer: (actor, record, answer) => policy.canAnswer(actor, record, answer),
    assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
    ...(onRefusal !== undefined && { onRefusal }),
  }
  const app = new Elysia().use(
    lugos<Ctx>({
      agents: { writer: agent('writer'), rival: agent('rival') },
      start: ({ resuming }) => {
        if (resuming && policy.refuseResume) return policy.refuseResume
        const model = queue.shift()
        return { input: 'Publish.', context: { marker: 'run' }, ...(model && { model }) }
      },
      approvals,
    }),
  )
  const newRun = async (runId: string, ...turns: (readonly ModelStreamPart[])[]) => {
    queue.push(fakeModel(turns))
    const response = await app.handle(
      rawRequest('/agents/writer/runs', newRunBody(runId), { actor: 'author' }),
    )
    const { interrupts, lugosRunId } = await framesOf(response)
    return { ids: interrupts.map((interrupt) => interrupt.id), runId: String(lugosRunId) }
  }
  const resume = (
    entries: readonly unknown[],
    { actor = 'editor', agent: name = 'writer' }: { actor?: string | null; agent?: string } = {},
  ) =>
    app.handle(
      rawRequest(`/agents/${name}/runs`, resumeBody('resume', entries), {
        ...(actor === null ? {} : { actor }),
      }),
    )
  return { app, desk, log, queue, calls, policy, newRun, resume, approvals }
}

/** The status and body text of a response; a stream counts as its status alone. */
const seen = async (response: Response) =>
  response.ok ? [response.status] : [response.status, await response.text()]

/**
 * Every resume of FR-FU8, in order, on a fresh app: the pre-desk refusals first (another
 * agent's run 404, unknown request 404, two runs 400, invalid payload 400, an elicitation
 * answered by another actor 403, canAnswer 403, then an accepted resume and a contradicting
 * answer 409), then those the plugin does not report (the caller's 401 and 429, a throwing
 * canAnswer 500, the desk's 400 on a write and 409 on an ended run) and an accepted resume.
 * Returns what each response showed and the ids involved.
 */
async function scenario(onRefusal?: OnRefusal) {
  const s = served(onRefusal)
  const one = await s.newRun('r1', toolTurn(['publish', 'archive']))
  const two = await s.newRun('r2', toolTurn(['publish']))
  const asked = await s.newRun('r3', callTurn({ name: 'ask', input: ASK }))
  const [p = '', q = ''] = one.ids
  const [o = ''] = two.ids
  const [e = ''] = asked.ids
  const both = [resolved(p), resolved(q)]
  const out: (number | string)[][] = []
  const record = async (response: Response) => out.push(await seen(response))

  // Refused before the desk.
  await record(await s.resume(both, { agent: 'rival' }))
  await record(await s.resume([resolved(p), resolved('unknown')]))
  await record(await s.resume([resolved(p), resolved(o)]))
  await record(await s.resume([resolved(p, { answer: 'maybe' }), resolved(q)]))
  await record(await s.resume([resolved(e, { action: 'decline' })]))
  s.policy.canAnswer = (_actor, answered) => answered.requestId !== q
  await record(await s.resume(both))
  s.policy.canAnswer = (actor) => actor === 'editor'
  s.queue.push(fakeModel([textTurn('Done.')]))
  await record(await s.resume([resolved(o)]))
  await record(await s.resume([resolved(o, { answer: 'denied', reason: 'No.' })]))

  // Not reported: the caller's own Responses, a throwing canAnswer, the desk's refusals.
  await record(await s.resume(both, { actor: null }))
  s.policy.refuseResume = new Response('Slow down.', { status: 429 })
  await record(await s.resume(both))
  delete s.policy.refuseResume
  s.policy.canAnswer = () => {
    throw new Error('the policy service is down')
  }
  await record(await s.resume(both))
  s.policy.canAnswer = (actor) => actor === 'editor'
  s.policy.refuseWrites = true
  await record(await s.resume(both))
  s.policy.refuseWrites = false
  await record(await s.resume([resolved(o)]))
  s.queue.push(fakeModel([textTurn('Done.')]))
  await record(await s.resume(both))
  return { out, ids: { p, q, o, e }, runs: { one, two, asked } }
}

describe('FR-FU8', () => {
  it("FR-FU8: given the Elysia plugin with approvals.onRefusal and resumes it refuses before the desk (a record of another agent's run 404, each refusal of the resume plan 400, 403, 404 and 409, a refusal by canAnswer 403), resumes refused by the desk, by the caller's actor or start Response, by a throwing canAnswer (500), or accepted, then onRefusal given as a non-function, when the resumes are posted and the plugin is built, then onRefusal is called once per pre-desk refusal, before the response, with status, actor, runId when one run is known and the answers' requestIds; it is not called for the others; without onRefusal every response is as today; a non-function onRefusal is refused when the plugin is built, as a missing required hook is", async () => {
    const reported: Parameters<OnRefusal>[0][] = []
    const withHook = await scenario((refusal) => {
      reported.push(refusal)
    })
    const { p, q, o, e } = withHook.ids
    const { one, two, asked } = withHook.runs
    const statuses = withHook.out.map(([status]) => status)
    expect(statuses).toEqual([404, 404, 400, 400, 403, 403, 200, 409, 401, 429, 500, 400, 409, 200])
    expect(reported).toEqual([
      { status: 404, actor: 'editor', runId: one.runId, requestIds: [p, q] },
      { status: 404, actor: 'editor', runId: one.runId, requestIds: [p, 'unknown'] },
      { status: 400, actor: 'editor', requestIds: [p, o] },
      { status: 400, actor: 'editor', runId: one.runId, requestIds: [p, q] },
      { status: 403, actor: 'editor', runId: asked.runId, requestIds: [e] },
      { status: 403, actor: 'editor', runId: one.runId, requestIds: [p, q] },
      { status: 409, actor: 'editor', runId: two.runId, requestIds: [o] },
    ])

    // Without onRefusal, every response is the same, status and body.
    const without = await scenario()
    expect(without.out).toEqual(withHook.out)

    // Awaited before the response: the 403 waits for the hook.
    const gate = latch()
    const order: string[] = []
    const s = served(async () => {
      order.push('hook started')
      await gate.promise
      order.push('hook done')
    })
    const [r = ''] = (await s.newRun('r1', toolTurn(['publish']))).ids
    s.policy.canAnswer = () => false
    const pending = s.resume([resolved(r)]).then((response) => {
      order.push(`response ${response.status}`)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(order).toEqual(['hook started'])
    gate.open()
    await pending
    expect(order).toEqual(['hook started', 'hook done', 'response 403'])

    // A non-function onRefusal is refused when the plugin is built, as a missing hook is.
    const { approvals } = served()
    const agents = {
      writer: defineAgent({ name: 'writer', model: fakeModel([]), budget: { maxSteps: 1 } }),
    }
    const start = () => ({ input: 'Hi' })
    const build = (hooks: unknown) => () =>
      // @ts-expect-error: the hooks are deliberately malformed.
      lugos({ agents, start, approvals: hooks })
    const { canAnswer: _dropped, ...missing } = approvals
    expect(build(missing)).toThrow(LugosConfigError)
    expect(build({ ...approvals, onRefusal: 'audit' })).toThrow(
      new LugosConfigError('lugos: approvals.onRefusal must be a function.'),
    )
    expect(build({ ...approvals, onRefusal: (_refusal: unknown) => undefined })).not.toThrow()
  })
})

describe('FR-FU9', () => {
  it('FR-FU9: given onRefusal that throws, and one that rejects, when a resume is refused before the desk, then the plugin answers 500 (the desk is not called)', async () => {
    const hooks: OnRefusal[] = [
      () => {
        throw new Error('the audit sink is down')
      },
      () => Promise.reject(new Error('the audit sink is down')),
    ]
    for (const onRefusal of hooks) {
      const s = served(onRefusal)
      const [r = ''] = (await s.newRun('r1', toolTurn(['publish']))).ids
      s.policy.canAnswer = () => false
      const refused = await s.resume([resolved(r)])
      expect(refused.status).toBe(500)
      expect(s.calls).toEqual({ answer: 0, resumeOptions: 0 })
      expect((await s.desk.get(r))?.status).toBe('pending')
      expect(s.log.started).toEqual([])
    }
  })
})
