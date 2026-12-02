// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: resume an interrupted run from the answers a client sends. The page answers an
// interrupt with a new AG-UI run whose body holds `resume` entries; the `resume` hook turns
// them into the stored run and its approvals, the requests still pending, or a `Response`. The
// guide does it with an approval desk (docs/guides/ag-ui.md, "A complete program", steps 4 and
// 5); this file keeps the requests in a `Map`, so that every step is visible.
import {
  type AguiPending,
  type AguiPendingRequest,
  type AguiRequestContext,
  type AguiResume,
  type AguiResumeEntry,
  aguiHandler,
  type InterruptEvent,
} from '@lugos/ag-ui'
import {
  type ApprovalAnswer,
  type Approvals,
  defineAgent,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

type Frame = { type: string; [key: string]: unknown }

const posted = (body: object) =>
  new Request('http://localhost/agents/editor/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ threadId: 'thread-1', messages: [], ...body }),
  })

const framesOf = async (response: Response): Promise<Frame[]> =>
  (await response.text())
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)))

const callPublish = (callId: string): ModelStreamPart[] => [
  { type: 'tool-call', callId, name: 'publish', input: '{}' },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const answer = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** An editor whose `publish` tool waits for a person; `published` lists who published. */
function editor(script: readonly (readonly ModelStreamPart[])[]) {
  const published: unknown[] = []
  const publish: Tool<unknown, { readonly user: string }> = {
    name: 'publish',
    description: 'Publishes the draft.',
    inputSchema: { type: 'object' },
    effect: 'write',
    needsApproval: true,
    execute: (_input, ctx) => {
      published.push(ctx.context)
      return { published: true }
    },
  }
  const model = fakeModel(script)
  const agent = defineAgent<{ readonly user: string }>({
    name: 'editor',
    model,
    tools: [publish],
    budget: { maxSteps: 4 },
  })
  return { agent, model, published }
}

/** The application's approval store: each recorded interrupt event, by its requestId. */
function approvalStore() {
  const requests = new Map<string, InterruptEvent>()
  const contexts: AguiRequestContext[] = []
  return {
    requests,
    contexts,
    interrupts: (events: readonly InterruptEvent[], ctx: AguiRequestContext) => {
      contexts.push(ctx)
      for (const event of events) requests.set(event.request.requestId, event)
      return Object.fromEntries(
        events.map((event) => [event.request.requestId, { expiresAt: '2200-01-01T00:00:00.000Z' }]),
      )
    },
  }
}

/** The interrupt ids a client reads from RUN_FINISHED's interrupt outcome. */
const interruptIdsOf = (frame: Frame | undefined): string[] => {
  const outcome = frame?.outcome
  if (typeof outcome !== 'object' || outcome === null || !('interrupts' in outcome)) return []
  const interrupts: unknown = outcome.interrupts
  return Array.isArray(interrupts)
    ? interrupts.flatMap((item: unknown) =>
        typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string'
          ? [item.id]
          : [],
      )
    : []
}

const approve = (ids: readonly string[], runId: string) => ({
  runId,
  resume: ids.map((interruptId) => ({
    interruptId,
    status: 'resolved',
    payload: { answer: 'approved' },
  })),
})

/**
 * The answer a resume entry carries. A cancelled entry is a denial; a resolved one reads the
 * page's payload, and anything but an explicit approval is a denial too.
 */
const answerOf = (entry: AguiResumeEntry): ApprovalAnswer => {
  if (entry.status === 'cancelled') return { answer: 'denied', reason: 'cancelled' }
  const payload = entry.payload
  const approved =
    typeof payload === 'object' &&
    payload !== null &&
    'answer' in payload &&
    payload.answer === 'approved'
  return approved
    ? { answer: 'approved' }
    : { answer: 'denied', reason: 'declined by the reviewer' }
}

describe('resuming a run from the answers of a client', () => {
  it("given a run that paused on an approval, when the client sends its approval as a new AG-UI run, then the resume hook gives the stored run and the approvals, the same lugos run goes on with its tool call, and the stream ends with the answer; an unknown interrupt gets the hook's own 409 as is", async () => {
    const { agent, published } = editor([callPublish('call-1'), answer('Published.')])
    const store = approvalStore()
    const unknown = new Response('This request is unknown or already answered.', { status: 409 })
    const handle = aguiHandler({
      agent,
      start: ({ request }) => ({
        input: 'Publish my draft.',
        context: { user: request.headers.get('x-user') ?? 'anonymous' },
      }),
      interrupts: store.interrupts,
      resume: ({ body }): AguiResume<{ readonly user: string }> | Response => {
        const [entry] = body.resume ?? []
        const stored = entry && store.requests.get(entry.interruptId)
        // A Response the hook returns is sent as is: status, headers and body.
        if (entry === undefined || stored === undefined) return unknown
        // The resumed run never inherits start's context: the hook gives its own.
        return {
          resume: stored.state,
          approvals: { [stored.request.requestId]: answerOf(entry) },
          context: { user: 'reviewer' },
        }
      },
    })

    const first = await framesOf(await handle(posted({ runId: 'run-1' })))
    const ids = interruptIdsOf(first.at(-1))
    expect(ids).toHaveLength(1)
    expect(published).toEqual([])
    const [stored] = store.requests.values()

    const second = await framesOf(await handle(posted(approve(ids, 'run-2'))))

    // A new AG-UI run with the client's run id, over the same lugos run.
    expect(second[0]).toMatchObject({
      type: 'RUN_STARTED',
      runId: 'run-2',
      metadata: { lugos: { runId: stored?.state.runId } },
    })
    expect(second[1]).toMatchObject({ type: 'TOOL_CALL_RESULT', toolCallId: 'call-1' })
    expect(second.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      runId: 'run-2',
      outcome: { type: 'success' },
      result: 'Published.',
    })
    expect(published).toEqual([{ user: 'reviewer' }])
    // An unknown interrupt id is the application's to refuse, with its own Response.
    const refused = await handle(posted(approve(['request-unknown'], 'run-3')))
    expect(refused).toBe(unknown)
    expect(await refused.text()).toBe('This request is unknown or already answered.')
  })

  it('given a run that paused on an approval, when the user cancels it in the page, then the tool does not run, the model receives the denial with its reason, and the run ends with its answer', async () => {
    const { agent, model, published } = editor([
      callPublish('call-1'),
      answer('I did not publish it.'),
    ])
    const store = approvalStore()
    const handle = aguiHandler({
      agent,
      start: () => ({ input: 'Publish my draft.' }),
      interrupts: store.interrupts,
      resume: ({ body }) => {
        const [entry] = body.resume ?? []
        const stored = entry && store.requests.get(entry.interruptId)
        if (entry === undefined || stored === undefined) return new Response(null, { status: 409 })
        return { resume: stored.state, approvals: { [stored.request.requestId]: answerOf(entry) } }
      },
    })
    const ids = interruptIdsOf((await framesOf(await handle(posted({ runId: 'run-1' })))).at(-1))

    const frames = await framesOf(
      await handle(
        posted({
          runId: 'run-2',
          resume: ids.map((interruptId) => ({ interruptId, status: 'cancelled' })),
        }),
      ),
    )

    expect(published).toEqual([])
    expect(frames.find((frame) => frame.type === 'TOOL_CALL_RESULT')).toMatchObject({
      toolCallId: 'call-1',
      content: expect.stringContaining('cancelled'),
    })
    expect(JSON.stringify(model.requests[1]?.messages)).toContain('cancelled')
    expect(frames.at(-1)).toMatchObject({
      outcome: { type: 'success' },
      result: 'I did not publish it.',
    })
  })

  it('given a resumed run that pauses again, when it is served, then the interrupts hook receives the request context of the resume, so the new request is bound to the user who answered', async () => {
    const { agent } = editor([callPublish('call-1'), callPublish('call-2')])
    const store = approvalStore()
    const handle = aguiHandler({
      agent,
      start: () => ({ input: 'Publish twice.' }),
      interrupts: store.interrupts,
      resume: ({ body }) => {
        const [entry] = body.resume ?? []
        const stored = entry && store.requests.get(entry.interruptId)
        return entry === undefined || stored === undefined
          ? new Response(null, { status: 409 })
          : { resume: stored.state, approvals: { [stored.request.requestId]: answerOf(entry) } }
      },
    })
    const first = posted({ runId: 'run-1' })
    const ids = interruptIdsOf((await framesOf(await handle(first))).at(-1))
    const second = posted(approve(ids, 'run-2'))

    const frames = await framesOf(await handle(second))

    expect(frames.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } })
    expect(store.contexts[0]?.request).toBe(first)
    expect(store.contexts[1]?.request).toBe(second)
    expect(store.contexts.map((ctx) => ctx.body.runId)).toEqual(['run-1', 'run-2'])
    expect(store.contexts[1]?.body.resume).toEqual(approve(ids, 'run-2').resume)
  })

  it('given a resume hook that finds requests still waiting for another answer, when it returns them as pending, then the client reads RUN_STARTED and an interrupt outcome listing them with their expiry, and no model call is made', async () => {
    const { agent, model } = editor([callPublish('call-1')])
    const store = approvalStore()
    const handle = aguiHandler({
      agent,
      start: () => ({ input: 'Publish my draft.' }),
      interrupts: store.interrupts,
      // A second reviewer must also approve: the request stays pending.
      resume: ({ body }): AguiPending => {
        const stored = store.requests.get(body.resume?.[0]?.interruptId ?? '')
        const pending: AguiPendingRequest[] = stored
          ? [{ request: stored.request, expiresAt: '2200-01-02T00:00:00.000Z' }]
          : []
        return { pending, runId: stored?.state.runId ?? '' }
      },
    })
    const first = await framesOf(await handle(posted({ runId: 'run-1' })))
    const ids = interruptIdsOf(first.at(-1))
    const [stored] = store.requests.values()

    const frames = await framesOf(await handle(posted(approve(ids, 'run-2'))))

    expect(frames).toEqual([
      {
        type: 'RUN_STARTED',
        threadId: 'thread-1',
        runId: 'run-2',
        protocolVersion: '1.0',
        metadata: { lugos: { runId: stored?.state.runId } },
      },
      {
        type: 'RUN_FINISHED',
        threadId: 'thread-1',
        runId: 'run-2',
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: ids[0],
              reason: 'tool_approval',
              message: stored?.request.reason,
              toolCallId: 'call-1',
              expiresAt: '2200-01-02T00:00:00.000Z',
              metadata: { lugos: { effect: 'write' } },
            },
          ],
        },
        // Nothing ran for this AG-UI run: its usage is zero.
        usage: [{ inputTokens: 0, outputTokens: 0 }],
        metadata: { lugos: { stopReason: 'interrupted' } },
      },
    ])
    expect(model.requests).toHaveLength(1)
  })

  it('given a resume that agent.run refuses, such as a per-run model with another id, when it is served, then the handler awaits release before answering 500, still answers 500 when release fails, and never calls release once the run started', async () => {
    const { agent } = editor([callPublish('call-1')])
    const store = approvalStore()
    await framesOf(
      await aguiHandler({
        agent,
        start: () => ({ input: 'Publish.' }),
        interrupts: store.interrupts,
      })(posted({ runId: 'run-1' })),
    )
    const [stored] = store.requests.values()
    if (stored === undefined) throw new Error('the run did not pause')
    const log: string[] = []
    const resumeWith = (model: ReturnType<typeof fakeModel>, release: () => Promise<void>) =>
      aguiHandler({
        agent,
        start: () => ({ input: 'Publish.' }),
        interrupts: store.interrupts,
        // `release` gives the claim on the stored run back, so the same answers can be resent.
        resume: () => ({
          resume: stored.state,
          approvals: { [stored.request.requestId]: { answer: 'approved' } },
          model,
          release,
        }),
      })
    const released = async () => {
      await Promise.resolve()
      log.push('released')
    }
    const send = async (handle: (request: Request) => Promise<Response>) => {
      const response = await handle(posted(approve([stored.request.requestId], 'run-2')))
      log.push(`answered ${response.status}`)
      return response
    }

    await send(resumeWith(fakeModel([], { id: 'other:model' }), released))
    await send(
      resumeWith(fakeModel([], { id: 'other:model' }), async () => {
        log.push('release failed')
        throw new Error('the store is down')
      }),
    )
    const ok = await send(resumeWith(fakeModel([answer('Published.')]), released))

    expect(log).toEqual([
      'released',
      'answered 500',
      'release failed',
      'answered 500',
      'answered 200',
    ])
    expect((await framesOf(ok)).at(-1)).toMatchObject({ outcome: { type: 'success' } })
  })

  it('given a handler without a resume hook, or a resume hook that throws, when a body with resume entries comes in, then the client gets 400 or a generic 500 and nothing runs', async () => {
    const model = fakeModel([])
    const agent = defineAgent({ name: 'editor', model, budget: { maxSteps: 2 } })
    const starts: boolean[] = []
    const start = ({ resuming }: { resuming: boolean }) => {
      starts.push(resuming)
      return { input: 'Publish.' }
    }
    const body = approve(['request-1'], 'run-2')

    const noResume = await aguiHandler({ agent, start })(posted(body))
    const throwing = await aguiHandler({
      agent,
      start,
      resume: () => {
        throw new Error('SECRET: the approval store is down')
      },
    })(posted(body))

    expect(noResume.status).toBe(400)
    expect(throwing.status).toBe(500)
    expect(await throwing.text()).not.toContain('SECRET')
    expect(starts).toEqual([])
    expect(model.requests).toEqual([])
    // The approvals are core's, by requestId: the interruptId the client answers with.
    expectTypeOf<AguiResume['approvals']>().toEqualTypeOf<Approvals>()
  })
})
