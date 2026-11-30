// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The handler's M4 hooks (ADR 0007, sections 3, 4 and 6): conversations, the request context
// of `interrupts` on a resume, and `release`. These are the handler halves of FR-CV6, FR-ASK9
// and FR-RV4, whose acceptance tests run through the Elysia plugin.
import type { ConversationExchange, ConversationStore, ModelRequest, Tool } from '@lugos/core'
import { fakeModel, memoryConversationStore } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import {
  type AguiRequestContext,
  type AguiStart,
  type AguiStartContext,
  aguiHandler,
  type InterruptEvent,
} from '../../src/index.ts'
import { parseFrames, runBody, runRequest } from '../support/client.ts'
import { failure, reply, scripted, tool } from '../support/runs.ts'

/** A memory store that logs each call. */
function loggedStore() {
  const inner = memoryConversationStore()
  const calls: unknown[] = []
  const store: ConversationStore = {
    load: (id, query) => {
      calls.push(['load', id, query])
      return inner.load(id, query)
    },
    append: (id, exchange: ConversationExchange) => {
      calls.push(['append', id, { input: exchange.input, output: exchange.output }])
      return inner.append(id, exchange)
    },
  }
  return { store, calls, inner }
}

/** A new-run request whose `x-conversation` header carries the conversation id, if any. */
function postedAs(threadId: string, runId: string, input: string, conversation?: string) {
  const request = runRequest(runBody(threadId, runId, input))
  if (conversation !== undefined) request.headers.set('x-conversation', conversation)
  return request
}

/** `start` as an application writes it: the last user message, the id from a header. */
const fromHeader = ({ request, body }: AguiStartContext): AguiStart => {
  const last = body.messages.at(-1)
  const conversationId = request.headers.get('x-conversation')
  return {
    input: typeof last?.content === 'string' ? last.content : '',
    ...(conversationId === null ? {} : { conversationId }),
  }
}

const textsOf = (request: ModelRequest | undefined) =>
  (request?.messages ?? []).flatMap((message) =>
    typeof message.content === 'string'
      ? [`${message.role}:${message.content}`]
      : message.content.flatMap((part) =>
          part.type === 'text' ? [`${message.role}:${part.text}`] : [],
        ),
  )

const publish = (): Tool => ({ ...tool('publish'), effect: 'write', needsApproval: true })

const resumeBody = (requestId: string, runId: string) => ({
  ...runBody('t1', runId),
  resume: [
    { interruptId: requestId, status: 'resolved' as const, payload: { answer: 'approved' } },
  ],
})

/** Serves a new run of `handler` and returns the interrupt events its hook received. */
async function interrupted(
  handler: (request: Request) => Promise<Response>,
  seen: InterruptEvent[][],
) {
  await (await handler(postedAs('t1', 'r1', 'Publish', 'c1'))).text()
  const event = seen.at(-1)?.[0]
  if (event === undefined) throw new Error('the run was not interrupted')
  return event
}

describe('aguiHandler conversations', () => {
  it('gives a new run the store and the conversationId that start returns, and a run without one no store call, whatever the threadId', async () => {
    const { store, calls } = loggedStore()
    const model = fakeModel([reply(['O1']), reply(['O2']), reply(['O3']), reply(['O4'])])
    const handler = aguiHandler({
      agent: scripted([]).agent,
      start: (ctx) => ({ ...fromHeader(ctx), model }),
      conversations: store,
    })
    const runs = [
      postedAs('t1', 'r1', 'Q1', 'c1'),
      postedAs('t2', 'r2', 'Q2', 'c1'),
      postedAs('t1', 'r3', 'Q3', 'c2'),
      postedAs('t1', 'r4', 'Q4'),
    ]
    for (const request of runs) {
      expect(parseFrames(await (await handler(request)).text()).at(-1)?.type).toBe('RUN_FINISHED')
    }
    expect(calls).toEqual([
      ['load', 'c1', { last: 10 }],
      ['append', 'c1', { input: 'Q1', output: 'O1' }],
      ['load', 'c1', { last: 10 }],
      ['append', 'c1', { input: 'Q2', output: 'O2' }],
      ['load', 'c2', { last: 10 }],
      ['append', 'c2', { input: 'Q3', output: 'O3' }],
    ])
    expect(textsOf(model.requests[1])).toEqual(['user:Q1', 'assistant:O1', 'user:Q2'])
    expect(textsOf(model.requests[2])).toEqual(['user:Q3'])
    expect(textsOf(model.requests[3])).toEqual(['user:Q4'])
  })

  it('gives a resume the store and never an id: the resumed run appends to the conversation of the run it resumes, even when the resume hook passes on what start returns when resuming', async () => {
    const { store, calls, inner } = loggedStore()
    const seen: InterruptEvent[][] = []
    const options = {
      agent: scripted([reply([], [{ callId: 'call-1', name: 'publish' }]), reply(['Published.'])], {
        tools: [publish()],
      }).agent,
      start: fromHeader,
      conversations: store,
      interrupts: (events: readonly InterruptEvent[]) => {
        seen.push([...events])
        return {}
      },
    }
    const { request, state } = await interrupted(aguiHandler(options), seen)
    const handler = aguiHandler({
      ...options,
      resume: async ({ request: resuming, body }) => {
        // An application that passes on the whole of `start`'s answer when resuming.
        const started = fromHeader({ request: resuming, body, resuming: true })
        return {
          ...started,
          resume: state,
          approvals: { [request.requestId]: { answer: 'approved' } },
        }
      },
    })
    const forged = runRequest(resumeBody(request.requestId, 'r2'))
    forged.headers.set('x-conversation', 'c-other')
    expect(parseFrames(await (await handler(forged)).text()).at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'success' },
    })
    expect(calls).toEqual([
      ['load', 'c1', { last: 10 }],
      ['append', 'c1', { input: 'Publish', output: 'Published.' }],
    ])
    expect(await inner.load('c-other', { last: 10 })).toEqual([])
  })
})

describe('aguiHandler interrupts hook', () => {
  it("receives the request context of the AG-UI run whose execution raised the interrupts: the new run's, then the resume's that interrupts again", async () => {
    const seen: InterruptEvent[][] = []
    const contexts: AguiRequestContext[] = []
    const options = {
      agent: scripted(
        [
          reply([], [{ callId: 'call-1', name: 'publish' }]),
          reply([], [{ callId: 'call-2', name: 'publish' }]),
        ],
        { tools: [publish()] },
      ).agent,
      start: fromHeader,
      interrupts: (events: readonly InterruptEvent[], ctx: AguiRequestContext) => {
        seen.push([...events])
        contexts.push(ctx)
        return {}
      },
    }
    const first = postedAs('t1', 'r1', 'Publish', 'c1')
    await (await aguiHandler(options)(first)).text()
    const event = seen[0]?.[0]
    if (event === undefined) throw new Error('the run was not interrupted')
    const { request, state } = event
    const handler = aguiHandler({
      ...options,
      resume: () => ({ resume: state, approvals: { [request.requestId]: { answer: 'approved' } } }),
    })
    const second = runRequest(resumeBody(request.requestId, 'r2'))
    const frames = parseFrames(await (await handler(second)).text())
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } })
    expect(contexts).toHaveLength(2)
    expect(contexts[0]?.request).toBe(first)
    expect(contexts[1]?.request).toBe(second)
    expect(contexts.map((ctx) => ctx?.body.runId)).toEqual(['r1', 'r2'])
    expect(contexts[1]?.body.resume).toEqual(resumeBody(request.requestId, 'r2').resume)
  })
})

describe('aguiHandler release', () => {
  it('awaits release before answering 500 when agent.run throws on a resume, answers 500 when release itself throws, and never calls it otherwise', async () => {
    const seen: InterruptEvent[][] = []
    const base = {
      agent: scripted([reply([], [{ callId: 'call-1', name: 'publish' }])], {
        tools: [publish()],
      }).agent,
      start: fromHeader,
      interrupts: (events: readonly InterruptEvent[]) => {
        seen.push([...events])
        return {}
      },
    }
    const { request, state } = await interrupted(aguiHandler(base), seen)
    const approvals = { [request.requestId]: { answer: 'approved' as const } }
    const log: string[] = []
    const serve = async (perRun: ReturnType<typeof fakeModel>, release: () => Promise<void>) => {
      const handler = aguiHandler({
        ...base,
        resume: () => ({ resume: state, approvals, model: perRun, release }),
      })
      const response = await handler(runRequest(resumeBody(request.requestId, 'r2')))
      log.push(`answered ${response.status}`)
      return response
    }
    const released = async () => {
      await Promise.resolve()
      log.push('released')
    }
    const otherId = { ...fakeModel([]), id: 'other:model' }

    await serve(otherId, released)
    await serve(otherId, async () => {
      log.push('release failed')
      throw new Error('store down')
    })
    expect(log).toEqual(['released', 'answered 500', 'release failed', 'answered 500'])

    log.length = 0
    const ok = await serve(fakeModel([reply(['Published.'])]), released)
    expect(parseFrames(await ok.text()).at(-1)).toMatchObject({ outcome: { type: 'success' } })
    const failing = await serve(fakeModel([failure('down', false)]), released)
    expect(parseFrames(await failing.text()).at(-1)?.type).toBe('RUN_ERROR')
    const hookFails = aguiHandler({
      ...base,
      resume: () => {
        throw new Error('no store')
      },
    })
    expect((await hookFails(runRequest(resumeBody(request.requestId, 'r3')))).status).toBe(500)
    expect(log).toEqual(['answered 200', 'answered 200'])
  })
})
