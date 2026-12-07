// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: serve an agent to an AG-UI client. `aguiHandler` turns a `Request` whose body is a
// `RunAgentInput` into a `Response` that streams the run as Server-Sent Events. The guide runs
// the whole booking flow (docs/guides/ag-ui.md, "A complete program") and a body that is not
// JSON ("Failure cases"); this file shows what a client reads and which bodies are refused.
import {
  type AguiMessage,
  type AguiResumeEntry,
  type AguiRunInput,
  aguiHandler,
} from '@lugos/ag-ui'
import { defineAgent, type Tool } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks a word up in the dictionary.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ hits: 2 }),
}

/** An agent that looks a word up, then answers; fixed clock and ids keep the stream stable. */
const dictionary = () =>
  defineAgent({
    name: 'dictionary',
    model: fakeModel([
      [
        { type: 'text-delta', delta: 'Let me look.' },
        { type: 'tool-call', callId: 'call-1', name: 'lookup', input: '{"word":"lugos"}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
      [
        { type: 'text-delta', delta: 'Two entries.' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 20, outputTokens: 3 },
        },
      ],
    ]),
    tools: [lookup],
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds('lugos-'),
  })

/** What a browser posts: a `RunAgentInput` with the client's own thread and run ids. */
const post = (handle: (request: Request) => Promise<Response>, body: unknown) =>
  handle(
    new Request('http://localhost/agents/dictionary/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

const question = {
  threadId: 'thread-1',
  runId: 'run-1',
  messages: [{ id: 'm1', role: 'user', content: 'What does lugos mean?' }],
  tools: [],
  context: [],
}

describe('serving an agent to an AG-UI client', () => {
  it("given an agent served by aguiHandler, when a client posts a RunAgentInput, then it reads an SSE stream of one-line data frames from RUN_STARTED with the client's ids to RUN_FINISHED with the answer and the run's total usage", async () => {
    const handle = aguiHandler({
      agent: dictionary(),
      // `start` chooses the run's input: here the last user message.
      start: ({ body }) => {
        const last = body.messages.findLast((message) => message.role === 'user')
        return typeof last?.content === 'string'
          ? { input: last.content }
          : new Response('No question.', { status: 400 })
      },
    })

    const response = await post(handle, question)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    // Each frame is `data: `, one event's JSON text on one line, then a blank line.
    const text = await response.text()
    expect(text.endsWith('\n\n')).toBe(true)
    const frames = text.slice(0, -2).split('\n\n')
    for (const frame of frames) expect(frame).toMatch(/^data: [^\n]+$/)
    const events: { type: string; [key: string]: unknown }[] = frames.map((frame) =>
      JSON.parse(frame.slice('data: '.length)),
    )

    // The AG-UI ids are the client's; the lugos run id travels in metadata only.
    expect(events[0]).toEqual({
      type: 'RUN_STARTED',
      threadId: 'thread-1',
      runId: 'run-1',
      protocolVersion: '1.0',
      metadata: { lugos: { runId: 'lugos-1' } },
    })
    // Each model call's usage is a CUSTOM lugos.usage event; RUN_FINISHED carries the total.
    expect(
      events.filter((event) => event.type === 'CUSTOM').map((event) => event.value),
    ).toMatchObject([
      { usage: { inputTokens: 10, outputTokens: 5 } },
      { usage: { inputTokens: 20, outputTokens: 3 } },
    ])
    expect(events.at(-1)).toEqual({
      type: 'RUN_FINISHED',
      threadId: 'thread-1',
      runId: 'run-1',
      outcome: { type: 'success' },
      result: 'Two entries.',
      usage: [{ inputTokens: 30, outputTokens: 8 }],
      metadata: { lugos: { stopReason: 'end' } },
    })
  })

  it('FR-AG7: given bodies that are not JSON or not a RunAgentInput, resume entries sent to a handler without a resume hook, and a valid body whose start gives no input, when each is posted, then each response is 400 and not an event stream, no model call is made, and start and resume are never called for the invalid bodies', async () => {
    const called: string[] = []
    const model = fakeModel([])
    const agent = defineAgent({ name: 'dictionary', model, budget: { maxSteps: 2 } })
    const handle = aguiHandler({
      agent,
      start: () => {
        called.push('start')
        return { input: 'Hello' }
      },
      resume: () => {
        called.push('resume')
        return new Response(null, { status: 409 })
      },
    })
    const { threadId: _threadId, ...withoutThreadId } = question
    const { runId: _runId, ...withoutRunId } = question
    const { messages: _messages, ...withoutMessages } = question
    const invalid = [
      '{"threadId": "thread-1",', // not JSON
      [question], // not an object
      { ...question, threadId: '' }, // threadId and runId must be non-empty strings
      withoutThreadId,
      withoutRunId,
      withoutMessages,
      { ...question, messages: 'Hello' },
      { ...question, messages: [{ content: 'no role' }] }, // every message needs a string role
      { ...question, resume: [{ status: 'resolved' }] }, // a resume entry names its interrupt
      { ...question, resume: [{ interruptId: 'request-1', status: 'done' }] }, // resolved or cancelled
    ]
    // A handler that does not resume runs refuses resume entries.
    const noResume = aguiHandler({
      agent,
      start: () => {
        called.push('start')
        return { input: 'Hello' }
      },
    })
    const resumeEntries = {
      ...question,
      resume: [{ interruptId: 'request-1', status: 'resolved' }],
    }
    // A valid body, but start gives the run no input.
    const noInput = aguiHandler({
      agent,
      start: () => {
        called.push('start without input')
        return {}
      },
    })

    const responses = [
      ...(await Promise.all(invalid.map((body) => post(handle, body)))),
      await post(noResume, resumeEntries),
      await post(noInput, question),
    ]

    for (const response of responses) {
      expect(response.status).toBe(400)
      expect(response.headers.get('content-type')).not.toBe('text/event-stream')
    }
    expect(called).toEqual(['start without input'])
    expect(model.requests).toEqual([])
  })

  it('given a body with an empty resume list and keys lugos does not know, when it is posted, then it starts a new run and start sees the whole body', async () => {
    const seen: { body: AguiRunInput; resuming: boolean }[] = []
    const handle = aguiHandler({
      agent: dictionary(),
      start: ({ body, resuming }) => {
        seen.push({ body, resuming })
        return { input: 'What does lugos mean?' }
      },
    })

    const response = await post(handle, { ...question, resume: [], forwardedProps: { tab: 2 } })

    expect(response.status).toBe(200)
    expect(seen).toEqual([
      { body: { ...question, resume: [], forwardedProps: { tab: 2 } }, resuming: false },
    ])
    // The checked body types the fields lugos checked; the rest stays `unknown`.
    expectTypeOf<AguiRunInput['messages']>().toEqualTypeOf<readonly AguiMessage[]>()
    expectTypeOf<AguiMessage['role']>().toEqualTypeOf<string>()
    expectTypeOf<AguiResumeEntry['status']>().toEqualTypeOf<'resolved' | 'cancelled'>()
    expectTypeOf<AguiRunInput['forwardedProps']>().toEqualTypeOf<unknown>()
  })
})
