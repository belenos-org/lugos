// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: stop waiting for a remote agent.
// Guide: docs/guides/a2a.md, "Failure cases" (`aborted`). The run's signal aborts the blocking
// request in flight and the run ends `aborted`, whether it is the first message or the reply to
// a question. No `CancelTask` is sent: the remote task may keep running. The same holds when
// your own code calls the tool's `execute`.
import { connectA2a, type Fetch } from '@lugos/a2a'
import { defineAgent, type Tool, type ToolContext } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'research',
  supportedInterfaces: [
    { url: 'http://research.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}

/**
 * A slow remote agent. It answers the first `asks` messages with a question on task `task-1`,
 * then never answers again, giving up only when the request's signal aborts. `arrived`
 * resolves when a message reaches it that it will not answer.
 */
function slowAgent(asks = 0) {
  const requests: Request[] = []
  const bodies: { method: string; message: { taskId?: string } }[] = []
  let arrive = () => {}
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.method === 'GET') return Response.json(card)
    const body: { id: unknown; method: string; params: { message: { taskId?: string } } } =
      await request.json()
    bodies.push({ method: body.method, message: body.params.message })
    if (bodies.length <= asks) {
      const status = {
        state: 'TASK_STATE_INPUT_REQUIRED',
        message: { messageId: 'q', role: 'ROLE_AGENT', parts: [{ text: 'Which topic?' }] },
      }
      const task = { id: 'task-1', contextId: 'context-1', status }
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { task } })
    }
    arrive()
    return new Promise<Response>((_, reject) => {
      if (request.signal.aborted) reject(request.signal.reason)
      request.signal.addEventListener('abort', () => reject(request.signal.reason))
    })
  }
  return { fetch, requests, bodies, arrived }
}

/** How `promise` settles within a second: its value, its rejection, or `still pending`. */
async function settled(promise: unknown): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve('still pending'), 1_000)
  })
  try {
    return await Promise.race([Promise.resolve(promise).catch((error: unknown) => error), late])
  } finally {
    clearTimeout(timer)
  }
}

/** An assistant whose model calls `tool` once. */
const assistant = (tool: Tool) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'research', input: '{"message":"Dig."}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 2 },
  })

/** What a tool's `execute` gets when your own code calls it outside a run. */
const contextWith = (signal: AbortSignal): ToolContext => ({
  context: undefined,
  signal,
  step: 1,
  callId: 'c1',
  idempotencyKey: 'my-run:1:0',
})

describe('stop a delegated task', () => {
  it('given a remote agent that has not answered yet, when the run’s signal aborts during the first message or during the person’s reply to a remote question, or your own code aborts execute, then the request in flight is aborted, the run ends aborted, execute rejects with exactly the signal’s reason (Regression: M7 judge, F2), and no CancelTask or other request is sent', async () => {
    const remote = slowAgent()
    const { tool } = await connectA2a({ url: 'http://research.test', fetch: remote.fetch })
    const controller = new AbortController()
    // A run starts when you read its result or its events.
    const finished = assistant(tool).run('Research this.', { signal: controller.signal }).result
    await remote.arrived
    controller.abort(new Error('the user left'))

    expect(await settled(finished)).toMatchObject({ stopReason: 'aborted' })
    expect(remote.requests.map(({ method }) => method)).toEqual(['GET', 'POST'])
    expect(remote.requests[1]?.signal.aborted).toBe(true)

    // The same while the person's reply to a remote question is in flight.
    const asking = slowAgent(1)
    const connection = await connectA2a({ url: 'http://research.test', fetch: asking.fetch })
    const agent = assistant(connection.tool)
    const asked = await agent.run('Research this.').result
    if (asked.state === undefined) throw new Error('an interrupted run carries its state')
    const [question] = asked.state.approvals
    const stop = new AbortController()
    const resumed = agent.run(undefined, {
      resume: asked.state,
      approvals: {
        [question?.requestId ?? '']: { answer: 'approved', content: { reply: 'Rivers' } },
      },
      signal: stop.signal,
    }).result
    await asking.arrived
    stop.abort(new Error('the user left'))
    expect(await settled(resumed)).toMatchObject({ stopReason: 'aborted' })
    expect(asking.bodies.map(({ method }) => method)).toEqual(['SendMessage', 'SendMessage'])
    expect(asking.bodies[1]?.message.taskId).toBe('task-1')
    expect(asking.requests.at(-1)?.signal.aborted).toBe(true)

    // Regression: M7 judge, F2. Your own code calling execute gets a rejection with the signal's
    // reason: a tool_failed value would let a durable journal record a failure, not an abort.
    const direct = slowAgent()
    const own = await connectA2a({ url: 'http://research.test', fetch: direct.fetch })
    const inFlight = new AbortController()
    const reason = new Error('stopped in flight')
    const pending = own.tool.execute({ message: 'Dig.' }, contextWith(inFlight.signal))
    await direct.arrived
    inFlight.abort(reason)
    expect(await settled(pending)).toBe(reason)
    expect(direct.requests.filter(({ method }) => method === 'POST')).toHaveLength(1)

    // A signal aborted before execute runs: nothing is sent.
    const before = direct.requests.length
    const already = new AbortController()
    const earlier = new Error('already stopped')
    already.abort(earlier)
    expect(await settled(own.tool.execute({ message: 'Dig.' }, contextWith(already.signal)))).toBe(
      earlier,
    )
    expect(direct.requests).toHaveLength(before)
  })
})
