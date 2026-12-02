// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: decide who may answer an approval request, with the `approvals` hooks: `actor` (who
// calls), `canAnswer` (may this actor give this answer to this request) and `assign` (who is
// asked, for how long). The guide's failure cases show 401, 403 and 409 on one request:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/elysia.md#failure-cases
// This file shows a policy per tool and per answer, `assign` routing by the asking actor, the
// strict consent of `canAnswer`, the order of the checks, the malformed answers a browser may
// send, and that every refusal writes nothing, so the right resume still works afterwards.
import {
  type ApprovalAnswer,
  type ApprovalRecord,
  defineAgent,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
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
 * A newsroom app whose tools (`publish` unless `tools` says otherwise) need approval, with the
 * policy `canAnswer`, an optional `assign` (every request to `editor` by default) and a `start`
 * that can refuse resumes. It returns the app's routes as functions and the input of each tool
 * call that ran.
 */
function newsroom(
  canAnswer: LugosApprovals['canAnswer'],
  options: { readonly tools?: readonly string[]; readonly assign?: LugosApprovals['assign'] } = {},
) {
  const { tools = ['publish'], assign = () => ({ assignees: ['editor'], ttlMs: 86_400_000 }) } =
    options
  const ran: unknown[] = []
  const limits: { resume?: Response } = {}
  const approved = (name: string): Tool => ({
    name,
    description: `Runs ${name} on an article.`,
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } } },
    effect: 'write',
    needsApproval: true,
    execute: (input) => {
      ran.push(input)
      return `${name} done`
    },
  })
  // Scripted models, one per run: a new run asks for one tool call per tool, a resumed one answers.
  const asks = () =>
    fakeModel([
      [
        ...tools.map(
          (name): ModelStreamPart => ({
            type: 'tool-call',
            callId: `call-${name}`,
            name,
            input: '{"slug":"draft"}',
          }),
        ),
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
    tools: tools.map(approved),
    budget: { maxSteps: 4 },
  })
  const approvals: LugosApprovals = {
    desk: createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } }),
    // Your session lookup; a header stands in for it here.
    actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
    canAnswer,
    assign,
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
    return (await requests())[0] ?? ''
  }
  /** `user` starts a run, which waits for approval; returns the request ids of its interrupt. */
  async function requests(user = 'alice') {
    const { finished } = await post({}, user)
    return finished?.outcome?.interrupts?.map((interrupt) => interrupt.id) ?? []
  }
  const approve = (interruptId: string, input?: object) => ({
    interruptId,
    status: 'resolved',
    payload: input === undefined ? { answer: 'approved' } : { answer: 'approved', input },
  })
  const resume = (entries: readonly object[], user?: string) => post({ resume: entries }, user)

  return { ran, limits, interrupted, requests, approve, resume, queue, post }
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

  it('given a pending request, when resumes come without a user, from a user the policy refuses, name an unknown request beside it, name it twice, name it beside a request of another run, or meet a start that refuses resumes with 429, then they get 401, 403, 404, 400, 400 and 429 with the requests still pending, and the same approval then runs the tool', async () => {
    const app = newsroom((actor) => actor === 'editor')
    const id = await app.interrupted()

    // The actor hook runs before any lookup, so an anonymous caller learns nothing about ids.
    expect((await app.resume([app.approve('no-such-request')])).status).toBe(401)
    // The writer is not an editor: the policy refuses her.
    expect((await app.resume([app.approve(id)], 'alice')).status).toBe(403)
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

  it('given approvals hooks written by the application, when TypeScript checks them, then actor may return a user or a Response, canAnswer may answer asynchronously, and an assign returning a list of users is refused', () => {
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

  it('given a policy per tool (editors approve publish, archivists archive) and an assign that routes by the asking actor, when a run asks for both, then each reviewer sees the requests assigned to them, a resume answering both as the editor gets 403 with both pending, each reviewer answers their own, and the tools run once; a run started without a user ends with RUN_ERROR interrupt_not_recorded', async () => {
    const byTool = (actor: string, record: ApprovalRecord) =>
      record.toolName === 'archive' ? actor === 'archivist' : actor === 'editor'
    // `assign` sees the interrupt events and who raised them: interns' requests also go to a mentor.
    const app = newsroom(byTool, {
      tools: ['publish', 'archive'],
      assign: (_interrupts, { actor }) => ({
        assignees: actor === 'intern' ? ['editor', 'archivist', 'mentor'] : ['editor', 'archivist'],
        ttlMs: 86_400_000,
      }),
    })
    const [publish = '', archive = ''] = await app.requests('intern')
    expect(await app.queue('mentor')).toEqual(['pending', 'pending'])

    // `canAnswer` must consent to every entry: the editor may not archive.
    const both = [app.approve(publish), app.approve(archive)]
    expect((await app.resume(both, 'editor')).status).toBe(403)
    expect(await app.queue('editor')).toEqual(['pending', 'pending'])

    // Each reviewer answers their own request; the run goes on once both are answered.
    const partial = await app.resume([app.approve(publish)], 'editor')
    expect(partial.finished).toMatchObject({
      outcome: { type: 'interrupt', interrupts: [{ id: archive }] },
    })
    expect(app.ran).toEqual([])
    const final = await app.resume([app.approve(archive)], 'archivist')
    expect(final.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(app.ran).toEqual([{ slug: 'draft' }, { slug: 'draft' }])

    // Without a user, nobody could be asked: nothing is recorded and the run says so.
    const anonymous = await app.post({})
    expect(anonymous.finished).toMatchObject({ type: 'RUN_ERROR', code: 'interrupt_not_recorded' })
    expect(await app.queue('editor')).toEqual([])
  })

  it('given a pending request, when the browser sends a malformed answer (an approval with another key, a denial whose reason is not text, a form answer on a tool approval), then each gets 400 before canAnswer is asked, the request stays pending, and nothing runs', async () => {
    const consulted: string[] = []
    const app = newsroom((actor) => {
      consulted.push(actor)
      return actor === 'editor'
    })
    const id = await app.interrupted()
    const malformed = [
      { answer: 'approved', reason: 'Looks fine.' },
      { answer: 'denied', reason: 42 },
      { action: 'decline' },
      { slug: 'draft' },
    ]

    for (const payload of malformed) {
      const response = await app.resume(
        [{ interruptId: id, status: 'resolved', payload }],
        'editor',
      )
      expect(response.status).toBe(400)
    }

    expect(consulted).toEqual([])
    expect(await app.queue('editor')).toEqual(['pending'])
    expect(app.ran).toEqual([])
  })
})
