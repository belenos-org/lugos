// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: decide who may answer an approval request, with the `approvals` hooks: `actor` (who
// calls), `canAnswer` (may this actor give this answer to this request) and `assign` (who is
// asked, for how long). The guide's failure cases show 401, 403 and 409 on one request:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/elysia.md#failure-cases
// This file shows a policy that reads the answer, the strict consent of `canAnswer`, the order of
// the checks, and that every refusal writes nothing, so the right resume still works afterwards.
import { type ApprovalAnswer, type ApprovalRecord, defineAgent, type Tool } from '@lugos/core'
import { type LugosApprovals, lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, expectTypeOf, it } from 'vitest'

type Frame = {
  readonly type: string
  readonly outcome?: { readonly type: string; readonly interrupts?: readonly { id: string }[] }
  readonly [key: string]: unknown
}

/**
 * A newsroom app whose `publish` tool needs approval, with the policy `canAnswer` and a `start`
 * that can refuse resumes. It returns the app's routes as functions and what `publish` ran.
 */
function newsroom(canAnswer: LugosApprovals['canAnswer']) {
  const ran: unknown[] = []
  const limits: { resume?: Response } = {}
  const publish: Tool = {
    name: 'publish',
    description: 'Publish an article.',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } } },
    effect: 'write',
    needsApproval: true,
    execute: (input) => {
      ran.push(input)
      return 'published'
    },
  }
  // Scripted models, one per run: a new run asks to publish, a resumed one answers.
  const asks = () =>
    fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"slug":"draft"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ])
  const answers = () =>
    fakeModel([
      [
        { type: 'text-delta', delta: 'Done.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
  const writer = defineAgent({
    name: 'writer',
    model: fakeModel([]),
    tools: [publish],
    budget: { maxSteps: 4 },
  })
  const approvals: LugosApprovals = {
    desk: createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } }),
    // Your session lookup; a header stands in for it here.
    actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
    canAnswer,
    assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
  }
  const app = new Elysia().use(
    lugos({
      agents: { writer },
      start: ({ resuming }) => {
        if (resuming && limits.resume) return limits.resume // for example a rate limit
        // A resumed run inherits no model: `start` gives it again.
        return resuming ? { model: answers() } : { input: 'Publish the summary.', model: asks() }
      },
      approvals,
    }),
  )

  const post = async (body: object, user?: string) => {
    const response = await app.handle(
      new Request('http://localhost/agents/writer/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(user ? { 'x-user': user } : {}) },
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
    const text = response.ok ? await response.text() : ''
    const frames = text
      .split('\n\n')
      .filter((frame) => frame !== '')
      .map((frame): Frame => JSON.parse(frame.slice('data: '.length)))
    return { status: response.status, finished: frames.at(-1) }
  }
  /** The statuses of the requests in `user`'s queue. */
  const queue = async (user: string): Promise<readonly string[]> => {
    const response = await app.handle(
      new Request('http://localhost/approvals', { headers: { 'x-user': user } }),
    )
    const body: unknown = await response.json()
    return Array.isArray(body) ? body.map((record) => record.status) : []
  }

  /** Alice starts a run, which waits for approval; returns the request id of its interrupt. */
  async function interrupted() {
    const { finished } = await post({}, 'alice')
    return finished?.outcome?.interrupts?.[0]?.id ?? ''
  }
  const approve = (interruptId: string, input?: object) => ({
    interruptId,
    status: 'resolved',
    payload: input === undefined ? { answer: 'approved' } : { answer: 'approved', input },
  })
  const resume = (entries: readonly object[], user?: string) => post({ resume: entries }, user)

  return { ran, limits, interrupted, approve, resume, queue }
}

describe('decide who may answer', () => {
  it('given a canAnswer policy that lets editors approve but not edit, when an editor approves an edited input, then 403 and nothing is written; the same editor then approves as is and the tool runs with the model’s input', async () => {
    // `canAnswer` sees the answer the actor would give: here, approving as is only.
    const approveOnly = (actor: string, _record: ApprovalRecord, answer: ApprovalAnswer) =>
      actor === 'editor' && answer.answer === 'approved' && answer.input === undefined
    const app = newsroom(approveOnly)
    const id = await app.interrupted()

    const edited = await app.resume([app.approve(id, { slug: 'final' })], 'editor')

    expect(edited.status).toBe(403)
    expect(app.ran).toEqual([])
    expect(await app.queue('editor')).toEqual(['pending'])

    const approved = await app.resume([app.approve(id)], 'editor')

    expect(approved.status).toBe(200)
    expect(app.ran).toEqual([{ slug: 'draft' }])
    expect(approved.finished).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
  })

  it("given a canAnswer that returns a truthy value other than true, such as 'yes' or 1, when the editor approves, then 403: only exactly true consents", async () => {
    for (const consent of ['yes', 1, {}]) {
      const app = newsroom(() => consent)
      const id = await app.interrupted()

      expect((await app.resume([app.approve(id)], 'editor')).status).toBe(403)
      expect(app.ran).toEqual([])
    }
  })

  it('given a pending request, when resumes come without a user, name an unknown request beside it, name it twice, name it beside a request of another run, or meet a start that refuses resumes with 429, then they get 401, 404, 400, 400 and 429 with the requests still pending, and the same approval then runs the tool', async () => {
    const app = newsroom((actor) => actor === 'editor')
    const id = await app.interrupted()

    // The actor hook runs before any lookup, so an anonymous caller learns nothing about ids.
    expect((await app.resume([app.approve('no-such-request')])).status).toBe(401)
    // One unknown request fails the whole resume, even beside a known one.
    const mixed = [app.approve(id), app.approve('no-such-request')]
    expect((await app.resume(mixed, 'editor')).status).toBe(404)
    // One resume answers each request once, and only requests of one run.
    expect((await app.resume([app.approve(id), app.approve(id)], 'editor')).status).toBe(400)
    const other = await app.interrupted()
    expect((await app.resume([app.approve(id), app.approve(other)], 'editor')).status).toBe(400)
    // `start` runs after every check, and its Response is sent as is.
    app.limits.resume = new Response(null, { status: 429 })
    expect((await app.resume([app.approve(id)], 'editor')).status).toBe(429)
    expect(await app.queue('editor')).toEqual(['pending', 'pending'])
    expect(app.ran).toEqual([])

    delete app.limits.resume
    expect((await app.resume([app.approve(id)], 'editor')).status).toBe(200)
    expect(app.ran).toEqual([{ slug: 'draft' }])
  })

  it('given the approvals hooks, when they are typed, then actor returns a user or a Response, and canAnswer may answer asynchronously', () => {
    expectTypeOf<LugosApprovals['actor']>().returns.toEqualTypeOf<
      string | Response | Promise<string | Response>
    >()
    expectTypeOf<LugosApprovals['canAnswer']>().parameters.toEqualTypeOf<
      [actor: string, record: ApprovalRecord, answer: ApprovalAnswer]
    >()
    const approvals: Omit<LugosApprovals, 'desk'> = {
      actor: async () => 'editor',
      canAnswer: async () => true,
      // @ts-expect-error assign returns the assignees and their time to live, not a list of users
      assign: () => ['editor'],
    }
    expect(approvals).toBeDefined()
  })
})
