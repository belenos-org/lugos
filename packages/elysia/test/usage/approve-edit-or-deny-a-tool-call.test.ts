// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: approve, edit or deny a tool call that waits for a human, through an AG-UI resume.
// The guide runs the plain approval from start to end (a run interrupts, an editor reads the
// queue and approves): https://github.com/belenos-org/lugos/blob/main/docs/guides/elysia.md#a-complete-program
// This file shows what the guide does not: an edited input, a denial with a reason, a cancelled
// request, a request past its time to live, and the per-run context and model a resume needs.
import { defineAgent, type ModelStreamPart, type Tool } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'

type Frame = {
  readonly type: string
  readonly outcome?: { readonly type: string; readonly interrupts?: readonly { id: string }[] }
  readonly [key: string]: unknown
}
type User = { readonly user: string }

const DAY = 86_400_000

/** The application: a writer agent mounted under the route name `newsroom`. */
function newsroom() {
  // The server's clock; 2200-01-01T00:00:00.007Z, so the expiry shows its milliseconds.
  let now = Date.UTC(2200, 0, 1, 0, 0, 0, 7)
  const clock = { now: () => now }
  const published: { slug: unknown; by: string }[] = []
  const consulted: string[] = [] // the actors `canAnswer` was asked about

  const publish: Tool<unknown, User> = {
    name: 'publish',
    description: 'Publish an article.',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } } },
    effect: 'write',
    needsApproval: true,
    execute: (input, ctx) => {
      const slug = typeof input === 'object' && input !== null && 'slug' in input ? input.slug : ''
      published.push({ slug, by: ctx.context.user })
      return { published: slug }
    },
  }
  // The agent's own model has no script: each run gets the model `start` returns.
  const writer = defineAgent<User>({
    name: 'writer',
    model: fakeModel([]),
    tools: [publish],
    budget: { maxSteps: 4 },
  })

  // The models of the next runs, in order: the new run's, then its resume's.
  const models: ReturnType<typeof fakeModel>[] = []
  const userOf = (request: Request) => request.headers.get('x-user')

  const app = new Elysia().use(
    lugos<User>({
      // The route name is the application's; the run remembers its agent, `writer`.
      agents: { newsroom: writer },
      // A resumed run inherits neither context nor model: `start` gives them again.
      start: ({ request, resuming }) => {
        const model = models.shift()
        const context = { user: userOf(request) ?? 'anonymous' }
        return {
          ...(resuming ? {} : { input: 'Publish the harbour article.' }),
          context,
          ...(model === undefined ? {} : { model }),
        }
      },
      approvals: {
        desk: createApprovals({ store: memoryApprovalStore(), clock }),
        actor: (request) => userOf(request) ?? new Response(null, { status: 401 }),
        // Two reviewers: the editor and the chief editor.
        canAnswer: (actor) => {
          consulted.push(actor)
          return actor === 'editor' || actor === 'chief'
        },
        assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
      },
    }),
  )

  const post = async (user: string, body: object) => {
    const response = await app.handle(
      new Request('http://localhost/agents/newsroom/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user': user },
        body: JSON.stringify({
          threadId: 't1',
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
    return { status: response.status, frames, finished: frames.at(-1) }
  }

  /**
   * The writer starts a run whose model asks to publish each slug, one tool call each (`call-1`,
   * `call-2`…); it returns the request ids its interrupt lists, the first as `requestId`.
   */
  async function interrupted(...slugs: string[]) {
    const calls = slugs.map(
      (slug, index): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${index + 1}`,
        name: 'publish',
        input: JSON.stringify({ slug }),
      }),
    )
    models.push(
      fakeModel([[...calls, { type: 'finish', finishReason: { unified: 'tool-calls' } }]]),
    )
    const run = await post('alice', { runId: 'browser-run-1' })
    const ids = run.finished?.outcome?.interrupts?.map((interrupt) => interrupt.id) ?? []
    return { run, ids, requestId: ids[0] ?? '' }
  }

  /** The editor resumes with `entries`; the resumed model replies once and records what it saw. */
  async function resume(...entries: object[]) {
    const model = fakeModel([
      [
        { type: 'text-delta', delta: 'Noted.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    models.push(model)
    const resumed = await post('editor', { runId: 'browser-run-2', resume: entries })
    const toolResults = model.requests
      .flatMap((request) => request.messages)
      .flatMap((message) => (message.role === 'tool' ? message.content : []))
    return { ...resumed, toolResults, model }
  }

  return { published, consulted, post, interrupted, resume, later: (ms: number) => (now += ms) }
}

describe('approve, edit or deny a tool call', () => {
  it('given a write tool that needs approval, when the run interrupts and the editor approves an edited input, then the interrupt carries its expiry in ISO 8601, the tool runs once with the edited input in the context start gave the resume, and the run ends with success', async () => {
    const app = newsroom()

    const { run, requestId } = await app.interrupted('harbour-festval')

    expect(run.finished).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: {
        type: 'interrupt',
        interrupts: [{ id: requestId, expiresAt: '2200-01-02T00:00:00.007Z' }],
      },
    })
    expect(app.published).toEqual([]) // nothing runs before a human answers

    const resumed = await app.resume({
      interruptId: requestId,
      status: 'resolved',
      payload: { answer: 'approved', input: { slug: 'harbour-festival' } }, // the typo fixed
    })

    expect(resumed.status).toBe(200)
    expect(app.published).toEqual([{ slug: 'harbour-festival', by: 'editor' }])
    expect(resumed.finished).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
  })

  it('given an interrupted run, when the editor denies it with a reason or cancels it, then the tool never runs and the model receives a denied result whose message is the reason, or cancelled', async () => {
    const answers = [
      [
        { status: 'resolved', payload: { answer: 'denied', reason: 'Embargo until Monday.' } },
        'Embargo until Monday.',
      ],
      [{ status: 'cancelled' }, 'cancelled'],
    ] as const
    for (const [answer, message] of answers) {
      const app = newsroom()
      const { requestId } = await app.interrupted('harbour-festival')

      const resumed = await app.resume({ interruptId: requestId, ...answer })

      expect(app.published).toEqual([])
      expect(resumed.toolResults).toMatchObject([
        {
          type: 'tool-result',
          callId: 'call-1',
          name: 'publish',
          kind: 'denied',
          output: { code: 'denied', message },
        },
      ])
      expect(resumed.finished).toMatchObject({ outcome: { type: 'success' } })
    }
  })

  it('given a request past its time to live, when the editor approves it, then the run resumes as denied with the message expired and the tool never runs', async () => {
    const app = newsroom()
    const { requestId } = await app.interrupted('harbour-festival')
    app.later(DAY + 1)

    const resumed = await app.resume({
      interruptId: requestId,
      status: 'resolved',
      payload: { answer: 'approved' },
    })

    expect(resumed.status).toBe(200)
    expect(app.published).toEqual([])
    expect(resumed.toolResults).toMatchObject([
      {
        type: 'tool-result',
        callId: 'call-1',
        name: 'publish',
        kind: 'denied',
        output: { code: 'denied', message: 'expired' },
      },
    ])
  })

  it('given a run that asks to publish two articles, when the editor approves the first with an edited input, then the chief editor and then the editor send that answer again with an approval of the second, then the first resume lists only the second request and runs nothing, the chief editor gets 409, and the editor’s resume runs both tool calls once and ends with success', async () => {
    const app = newsroom()
    const { ids } = await app.interrupted('harbour-festval', 'market-day')
    const [first, second] = ids
    const edited = {
      interruptId: first,
      status: 'resolved',
      payload: { answer: 'approved', input: { slug: 'harbour-festival' } },
    }

    const partial = await app.resume(edited)

    // Nothing runs until every request of the run is answered.
    expect(partial.finished).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: {
        type: 'interrupt',
        interrupts: [{ id: second, expiresAt: '2200-01-02T00:00:00.007Z' }],
      },
    })
    expect(partial.model.requests).toEqual([])
    expect(app.published).toEqual([])

    // A client restored from the queue sends every answer: an answer repeated unchanged is fine,
    // but only from the reviewer who gave it. The chief editor contradicts the editor's answer.
    const approved = { interruptId: second, status: 'resolved', payload: { answer: 'approved' } }
    const chief = await app.post('chief', { runId: 'browser-run-3', resume: [edited, approved] })
    expect(chief.status).toBe(409)
    expect(app.consulted).not.toContain('chief') // refused before the policy is asked
    expect(app.published).toEqual([])

    const final = await app.resume(edited, approved)

    expect(final.status).toBe(200)
    expect(app.published).toEqual([
      { slug: 'harbour-festival', by: 'editor' },
      { slug: 'market-day', by: 'editor' },
    ])
    expect(final.finished).toMatchObject({ outcome: { type: 'success' } })
  })
})
