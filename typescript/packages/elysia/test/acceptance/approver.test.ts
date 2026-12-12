// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Who approves over the plugin (ADR 0030, section 5): the approver and the authorization come
// from the application's `identify` hook, never from the client, and the run's parties and a held
// call go through the routes with no other change.
import type { AguiStartContext } from '@lugos/ag-ui'
import type { AuthorizeRequest, ModelPort, ModelStreamPart, RunParties } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import type { LugosApprovals } from '../../src/index.ts'
import { aguiRouter } from '../../src/router.ts'
import { newRunBody, rawRequest, resumeBody } from '../support/client.ts'
import {
  approvalTool,
  type Ctx,
  DAY,
  FUTURE,
  framesOf,
  movableClock,
  resolved,
  textTurn,
  toolTurn,
} from '../support/runs.ts'

const parties: RunParties = {
  agent: { kind: 'agent', subject: 'spiffe://example.org/agents/writer' },
  user: { kind: 'user', subject: 'author' },
}

function served(identify?: LugosApprovals['identify']) {
  const clock = movableClock(FUTURE)
  const desk = createApprovals({
    store: memoryApprovalStore(),
    clock,
    runs: { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: 60_000 },
  })
  const checks: AuthorizeRequest[] = []
  const log = { started: [], ran: [] }
  const right = { down: false }
  const queue: ModelPort[] = []
  const agent = defineAgent<Ctx>({
    name: 'writer',
    model: fakeModel([]),
    tools: [approvalTool('publish', log)],
    authorizeTimeoutMs: 1_000,
    authorize(request) {
      checks.push(request)
      if (right.down) throw new Error('rights service down')
      return { kind: 'proceed' }
    },
    budget: { maxSteps: 4 },
    clock,
    ids: sequentialIds('run-'),
  })
  const handle = aguiRouter<Ctx>({
    agents: { writer: agent },
    start({ resuming }: AguiStartContext) {
      const model = queue.shift()
      return {
        input: 'Publish.',
        context: { marker: 'm' },
        ...(model && { model }),
        ...(!resuming && { durable: desk.durableRun({ parties }) }),
      }
    },
    approvals: {
      desk,
      actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
      canAnswer: (actor) => actor === 'editor',
      assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
      ...(identify && { identify }),
    },
  })
  const post = (body: unknown) =>
    handle(rawRequest('/agents/writer/runs', body, { actor: 'editor' }))
  return {
    clock,
    desk,
    checks,
    log,
    right,
    next: (...turns: readonly (readonly ModelStreamPart[])[]) => queue.push(fakeModel(turns)),
    newRun: async () => framesOf(await post(newRunBody('r1'))),
    resume: (entries: readonly unknown[], runId: string) => post(resumeBody(runId, entries)),
  }
}

describe('the approver over the plugin', () => {
  it('given an identify hook, when an actor answers, then the approver and the authorization it gives are stored and reach authorize with the parties of the run; a client that sends them gets 400', async () => {
    const seen: unknown[] = []
    const w = served(async (actor, record, answer) => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      seen.push([actor, record.toolName, answer])
      return {
        approver: { kind: 'user', issuer: 'https://id.example.org', subject: actor },
        authorization: { type: 'grant', reference: 'g-1' },
      }
    })
    w.next(toolTurn(['publish']))
    const id = (await w.newRun()).interrupts[0]?.id ?? ''
    const forged = { answer: 'approved', approver: { kind: 'user', subject: 'boss' } }
    expect((await w.resume([resolved(id, forged)], 'r2')).status).toBe(400)
    expect(seen).toEqual([])

    w.next(textTurn('Published.'))
    const resumed = await framesOf(await w.resume([resolved(id)], 'r3'))
    expect(resumed.finished).toMatchObject({ outcome: { type: 'success' } })
    const given = {
      approver: { kind: 'user', issuer: 'https://id.example.org', subject: 'editor' },
      authorization: { type: 'grant', reference: 'g-1' },
    }
    expect(seen).toEqual([['editor', 'publish', { answer: 'approved' }]])
    expect(await w.desk.get(id)).toMatchObject({ answeredBy: 'editor', ...given })
    expect(w.checks.map(({ approval }) => approval)).toEqual([{ requestId: id, ...given, parties }])
  })

  it('given an identify hook that throws or gives a signed token, when an actor answers, then nothing is written and nothing runs', async () => {
    const token = `${btoa('{"alg":"none"}').replaceAll('=', '')}.e30.c2ln`
    for (const [identify, status] of [
      [
        () => {
          throw new Error('the directory is down')
        },
        500,
      ],
      [() => ({ approver: { kind: 'user', subject: token } }) as const, 400],
    ] as const) {
      const w = served(identify)
      w.next(toolTurn(['publish']))
      const id = (await w.newRun()).interrupts[0]?.id ?? ''
      expect((await w.resume([resolved(id)], 'r2')).status).toBe(status)
      expect(await w.desk.get(id)).toMatchObject({ status: 'pending' })
      expect(w.log.ran).toEqual([])
    }
  })

  it('given an identify hook that gives more than references, when an actor answers, then the answer is stored under the actor of the request, and its decision is unchanged', async () => {
    const w = served(() =>
      JSON.parse('{ "approver": { "kind": "user", "subject": "x" }, "actor": "boss" }'),
    )
    w.next(toolTurn(['publish']))
    const id = (await w.newRun()).interrupts[0]?.id ?? ''
    w.next(textTurn('Published.'))
    expect((await w.resume([resolved(id)], 'r2')).status).toBe(200)
    expect(await w.desk.get(id)).toMatchObject({ status: 'approved', answeredBy: 'editor' })
  })

  it('given a held call whose authorization has lapsed, when the same answer is sent again, then the run resumes and the stream ends with a new request, whose approval runs the call once', async () => {
    const validUntil = FUTURE + 100_000
    const grants = [{ type: 'grant', reference: 'g-1', validUntil }]
    const w = served(() => {
      const [authorization = { type: 'grant', reference: 'g-2' }] = grants
      return { authorization }
    })
    w.next(toolTurn(['publish']))
    const id = (await w.newRun()).interrupts[0]?.id ?? ''
    w.right.down = true
    await framesOf(await w.resume([resolved(id)], 'r2'))
    w.right.down = false
    w.clock.set(validUntil)
    const again = await w.resume([resolved(id)], 'r3')
    expect(again.status).toBe(200)
    const { interrupts } = await framesOf(again)
    expect(interrupts).toHaveLength(1)
    expect(interrupts[0]?.id).not.toBe(id)
    expect(w.log.ran).toEqual([])
    grants.pop()
    w.next(textTurn('Published.'))
    const resumed = await framesOf(await w.resume([resolved(interrupts[0]?.id ?? '')], 'r4'))
    expect(resumed.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(w.log.ran).toHaveLength(1)
  })

  it('given a rights service that is down, when the approved call is held, then the stream ends with the same interrupt, marked as held, and the same answer sent again runs the call once the service is back', async () => {
    const w = served()
    w.next(toolTurn(['publish']))
    const id = (await w.newRun()).interrupts[0]?.id ?? ''
    w.right.down = true
    const held = await framesOf(await w.resume([resolved(id)], 'r2'))
    expect(held.finished).toMatchObject({
      outcome: { type: 'interrupt', interrupts: [{ id, metadata: { lugos: { held: 1 } } }] },
    })
    expect(w.log.ran).toEqual([])
    w.right.down = false
    w.next(textTurn('Published.'))
    const resumed = await framesOf(await w.resume([resolved(id)], 'r3'))
    expect(resumed.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(w.log.ran).toHaveLength(1)
  })
})
