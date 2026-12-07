// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: give the plugin an approval desk of your own, such as `createApprovals()` wrapped with a
// rule of the newsroom, and know what the browser gets when the desk refuses an answer. The
// plugin writes answers through `desk.answer` only after every other check, and a desk outcome
// other than `ok` or `expired` stops the resume with its status, before the run is claimed:
// `forbidden` 403, `invalid` 400, `missing` 404, `conflict` 409. A desk that no longer holds the
// run's state when the plugin asks for its resume options gives 404. The README's status table:
// https://github.com/belenos-org/lugos/tree/main/typescript/packages/elysia/README.md#routes-and-status-codes
import { defineAgent, type Tool } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import {
  type AnswerOutcome,
  type ApprovalDesk,
  createApprovals,
  memoryApprovalStore,
} from '@lugos/hitl'
import { fakeModel, fixedClock } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'

/** A newsroom whose desk is `wrap(createApprovals(...))`; returns its routes and what ran. */
function newsroom(wrap: (desk: ApprovalDesk) => ApprovalDesk) {
  const ran: unknown[] = []
  const publish: Tool = {
    name: 'publish',
    description: 'Publish an article.',
    inputSchema: { type: 'object' },
    effect: 'write',
    needsApproval: true,
    execute: (input) => {
      ran.push(input)
      return 'published'
    },
  }
  const writer = defineAgent({
    name: 'writer',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"slug":"harbour"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Published.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [publish],
    budget: { maxSteps: 4 },
  })
  const desk = wrap(createApprovals({ store: memoryApprovalStore(), clock: fixedClock(0) }))
  const app = new Elysia().use(
    lugos({
      agents: { writer },
      start: () => ({ input: 'Publish the harbour article.' }),
      approvals: {
        desk,
        actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
        canAnswer: (actor) => actor === 'editor',
        assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
      },
    }),
  )
  const post = (body: object) =>
    app.handle(
      new Request('http://localhost/agents/writer/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user': 'editor' },
        body: JSON.stringify({
          threadId: 't',
          runId: 'r',
          messages: [],
          tools: [],
          context: [],
          ...body,
        }),
      }),
    )
  /** A run that waits for approval; returns the request id. */
  async function interrupted() {
    await (await post({})).text()
    const [pending] = await desk.queue({ assignee: 'editor' })
    return pending?.requestId ?? ''
  }
  const approve = (interruptId: string) =>
    post({ resume: [{ interruptId, status: 'resolved', payload: { answer: 'approved' } }] })
  return { desk, ran, interrupted, approve }
}

describe('wrap the approval desk', () => {
  it('given a desk wrapped with a publishing freeze that refuses every answer as forbidden, desks that refuse an answer as invalid, find the record gone (missing) or meet another writer first (conflict), and a desk that no longer holds the run’s state, when the editor approves, then 403, 400, 404, 409 and 404 with nothing run; once the freeze is lifted, the same approval runs the tool', async () => {
    let frozen = true
    const shop = newsroom((desk) => ({
      ...desk,
      answer: async (requestId, input) =>
        frozen ? { kind: 'forbidden' } : desk.answer(requestId, input),
    }))
    const id = await shop.interrupted()

    expect((await shop.approve(id)).status).toBe(403)
    expect((await shop.desk.get(id))?.status).toBe('pending')
    expect(shop.ran).toEqual([])

    frozen = false
    const approved = await shop.approve(id)

    expect(approved.status).toBe(200)
    expect(await approved.text()).toContain('"outcome":{"type":"success"}')
    expect(shop.ran).toEqual([{ slug: 'harbour' }])

    // Other refusals a desk may give, each with its status.
    const refusals: [AnswerOutcome, number][] = [
      [{ kind: 'invalid' }, 400],
      [{ kind: 'missing' }, 404],
    ]
    for (const [outcome, status] of refusals) {
      const refusing = newsroom((desk) => ({ ...desk, answer: async () => outcome }))
      const pending = await refusing.interrupted()

      expect((await refusing.approve(pending)).status).toBe(status)
      expect((await refusing.desk.get(pending))?.status).toBe('pending')
      expect(refusing.ran).toEqual([])
    }

    // Another reviewer denies the request between the plugin's checks and its write.
    const raced = newsroom((desk) => ({
      ...desk,
      answer: async (requestId, input) => {
        await desk.answer(requestId, { answer: 'denied', reason: 'No.', actor: 'chief' })
        return desk.answer(requestId, input)
      },
    }))
    const denied = await raced.interrupted()

    expect((await raced.approve(denied)).status).toBe(409)
    expect(await raced.desk.get(denied)).toMatchObject({ status: 'denied', answeredBy: 'chief' })
    expect(raced.ran).toEqual([])

    // The desk no longer holds the run's state when the plugin asks for its resume options.
    const lost = newsroom((desk) => ({
      ...desk,
      resumeOptions: async () => ({ ready: false, reason: 'missing' }),
    }))
    const orphan = await lost.interrupted()

    expect((await lost.approve(orphan)).status).toBe(404)
    expect(lost.ran).toEqual([])
  })
})
