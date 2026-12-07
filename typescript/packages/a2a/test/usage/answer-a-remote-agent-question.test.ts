// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let a person answer the remote agent's question, maybe in another process.
// Guide: docs/guides/a2a.md, "The steps" (steps 5 and 6). A remote task in `INPUT_REQUIRED`
// interrupts the run with an elicitation: the agent's question and a one-field form `{ reply }`.
// The state is JSON: store it, connect again later, and resume with the person's reply, which
// goes to the same remote task. The remote agent here is a function answering in process.
import { connectA2a } from '@lugos/a2a'
import { defineAgent, type SerializedRunState, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'booking',
  supportedInterfaces: [
    { url: 'http://booking.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}

type SentMessage = {
  readonly messageId: string
  readonly taskId?: string
  readonly contextId?: string
  readonly parts: readonly { readonly text?: string }[]
}

/**
 * A remote booking agent: it asks each of `questions` in turn on the same task, then completes
 * it with the replies it got. A question `undefined` is an ask without any text.
 */
function bookingAgent(questions: readonly (string | undefined)[]) {
  const sent: SentMessage[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    if (request.method === 'GET') return Response.json(card)
    const { id, params }: { id: unknown; params: { message: SentMessage } } = await request.json()
    sent.push(params.message)
    const replies = sent.slice(1).map(({ parts }) => parts.map(({ text }) => text).join(''))
    const asking = sent.length <= questions.length
    const question = questions[sent.length - 1]
    const task = {
      id: 'task-1',
      contextId: 'context-1',
      status: asking
        ? {
            state: 'TASK_STATE_INPUT_REQUIRED',
            ...(question !== undefined && {
              message: { messageId: 'q', role: 'ROLE_AGENT', parts: [{ text: question }] },
            }),
          }
        : { state: 'TASK_STATE_COMPLETED' },
      artifacts: asking ? [] : [{ artifactId: 'b', parts: [{ text: `Booked: ${replies}.` }] }],
    }
    return Response.json({ jsonrpc: '2.0', id, result: { task } })
  }
  return { fetch, sent }
}

/** The assistant of one process: its model calls the tool, or reads the tool's result. */
const assistant = (tool: Tool) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'booking', input: '{"message":"Book a room."}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 4 },
  })

/** A later process: it reads the tool's result and ends. */
const resumer = (tool: Tool) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'text-delta', delta: 'Booked.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 4 },
  })

/** The state as another process reads it back from storage. */
const stored = (state: SerializedRunState | undefined): SerializedRunState =>
  JSON.parse(JSON.stringify(state ?? expect.fail('the run did not interrupt')))

describe('answer a remote agent’s question', () => {
  it('given a remote task that asks which city, then asks again without text, when each interrupted run is stored and resumed in another process with the person’s reply, then each reply goes to the same task and the model gets the completed booking; with maxRounds: 1 the second ask ends the tool call tool_failed', async () => {
    const remote = bookingAgent(['Which city?', undefined])
    // maxRounds bounds how many times one tool call may ask: here, twice.
    const connect = () =>
      connectA2a({ url: 'http://booking.test', fetch: remote.fetch, maxRounds: 2 })

    const asked = await assistant((await connect()).tool).run('Book me a room.').result
    expect(asked.stopReason).toBe('interrupted')
    let state = stored(asked.state)
    const [question] = state.approvals
    // Show the question next to the tool call's name: the text is the remote agent's own.
    expect(question?.call?.name).toBe('booking')
    expect(question?.elicitation).toEqual({
      message: 'Which city?',
      requestedSchema: {
        type: 'object',
        properties: { reply: { type: 'string', title: 'Reply' } },
        required: ['reply'],
      },
    })

    // Later, maybe in another process: connect again and resume with the person's reply.
    const questions: (string | undefined)[] = []
    const outputs: unknown[] = []
    for (const reply of ['Lyon', 'Saturday']) {
      const [pending] = state.approvals
      questions.push(pending?.elicitation?.message)
      const run = resumer((await connect()).tool).run(undefined, {
        resume: state,
        approvals: { [pending?.requestId ?? '']: { answer: 'approved', content: { reply } } },
      })
      for await (const event of run) {
        if (event.type === 'tool.result') outputs.push(event.result.output)
      }
      const result = await run.result
      if (result.stopReason === 'interrupted') state = stored(result.state)
      else expect(result.stopReason).toBe('end')
    }
    // An ask without text is shown in the tool's name.
    expect(questions).toEqual(['Which city?', 'The remote agent booking needs more input.'])
    expect(outputs).toEqual([
      { text: 'Booked: Lyon,Saturday.', taskId: 'task-1', contextId: 'context-1' },
    ])

    const [first, ...replies] = remote.sent
    expect(first).not.toHaveProperty('taskId')
    expect(replies).toMatchObject([
      { taskId: 'task-1', contextId: 'context-1', parts: [{ text: 'Lyon' }] },
      { taskId: 'task-1', contextId: 'context-1', parts: [{ text: 'Saturday' }] },
    ])
    // Same tool call, next round: the messageId ends with the round, 0, then 1, then 2.
    expect(remote.sent.map(({ messageId }) => messageId)).toEqual([
      expect.stringMatching(/:0$/),
      first?.messageId.replace(/:0$/, ':1'),
      first?.messageId.replace(/:0$/, ':2'),
    ])

    // With maxRounds: 1, the second ask is a tool_failed value for the model, not a question.
    const strict = bookingAgent(['Which city?', 'Which day?'])
    const once = () => connectA2a({ url: 'http://booking.test', fetch: strict.fetch, maxRounds: 1 })
    const firstAsk = await assistant((await once()).tool).run('Book me a room.').result
    expect(firstAsk.stopReason).toBe('interrupted')
    const saved = stored(firstAsk.state)
    const [only] = saved.approvals
    const failures: unknown[] = []
    const capped = resumer((await once()).tool).run(undefined, {
      resume: saved,
      approvals: { [only?.requestId ?? '']: { answer: 'approved', content: { reply: 'Lyon' } } },
    })
    for await (const event of capped) {
      if (event.type === 'tool.result') failures.push(event.result.output)
    }
    expect((await capped.result).stopReason).toBe('end')
    expect(failures).toMatchObject([{ code: 'tool_failed' }])
    // The model is told why: the remote agent asked more than maxRounds times.
    expect(JSON.stringify(failures)).toContain('more than 1 time')
  })

  it('given a question, when the person denies it, answers with more than a reply, or the stored state was altered, then the tool call ends denied, input_invalid or tool_failed and nothing more is sent', async () => {
    const remote = bookingAgent(['Which city?'])
    const connect = () => connectA2a({ url: 'http://booking.test', fetch: remote.fetch })
    const asked = await assistant((await connect()).tool).run('Book me a room.').result
    const state = stored(asked.state)
    const [question] = state.approvals
    const requestId = question?.requestId ?? ''

    /** Resumes `from` with `answer`: the tool result the model got. */
    const resume = async (
      from: SerializedRunState,
      answer:
        | { answer: 'approved'; content: { reply: string; city?: string } }
        | {
            answer: 'denied'
            reason: string
          },
    ) => {
      const results: { kind: string; output: unknown }[] = []
      const run = resumer((await connect()).tool).run(undefined, {
        resume: from,
        approvals: { [requestId]: answer },
      })
      for await (const event of run) {
        if (event.type === 'tool.result') results.push(event.result)
      }
      expect((await run.result).stopReason).toBe('end')
      return results
    }

    // Denied: the model is told, and the remote task is not (it waits until it expires).
    expect(await resume(state, { answer: 'denied', reason: 'Not now.' })).toMatchObject([
      { kind: 'denied' },
    ])
    // The answer must hold only a string reply.
    expect(
      await resume(state, { answer: 'approved', content: { reply: 'Lyon', city: 'Lyon' } }),
    ).toMatchObject([{ kind: 'error', output: { code: 'input_invalid' } }])
    // A state edited outside lugos: its stored round is not one lugos wrote.
    const altered: SerializedRunState = {
      ...state,
      approvals: state.approvals.map((request) => ({
        ...request,
        carry: { taskId: 'task-1', contextId: 'context-1', round: 1.5 },
      })),
    }
    expect(await resume(altered, { answer: 'approved', content: { reply: 'Lyon' } })).toMatchObject(
      [{ kind: 'error', output: { code: 'tool_failed' } }],
    )
    expect(remote.sent).toHaveLength(1)
  })
})
