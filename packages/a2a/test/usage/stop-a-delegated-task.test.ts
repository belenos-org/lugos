// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: stop waiting for a remote agent.
// Guide: docs/guides/a2a.md, "Failure cases" (`aborted`). The run's signal aborts the blocking
// request in flight and the run ends `aborted`. No `CancelTask` is sent: the remote task may
// keep running. The same holds when your own code calls the tool's `execute`.
import { connectA2a, type Fetch } from '@lugos/a2a'
import { defineAgent, type ToolContext } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'research',
  supportedInterfaces: [
    { url: 'http://research.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}

/**
 * A slow remote agent: it never answers a `SendMessage`, and gives up only when the request's
 * signal aborts. `arrived` resolves when a message reaches it.
 */
function slowAgent() {
  const requests: Request[] = []
  let arrive = () => {}
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.method === 'GET') return Response.json(card)
    arrive()
    return new Promise<Response>((_, reject) => {
      if (request.signal.aborted) reject(request.signal.reason)
      request.signal.addEventListener('abort', () => reject(request.signal.reason))
    })
  }
  return { fetch, requests, arrived }
}

/** What a tool's `execute` gets when your own code calls it outside a run. */
const contextWith = (signal: AbortSignal): ToolContext => ({
  context: undefined,
  signal,
  step: 1,
  callId: 'c1',
  idempotencyKey: 'my-run:1:0',
})

describe('stop a delegated task', () => {
  it('given a remote agent that has not answered yet, when the run’s signal aborts, then the request in flight is aborted, the run ends aborted and nothing else is sent', async () => {
    const remote = slowAgent()
    const { tool } = await connectA2a({ url: 'http://research.test', fetch: remote.fetch })
    const agent = defineAgent({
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
    const controller = new AbortController()
    // A run starts when you read its result or its events.
    const finished = agent.run('Research this.', { signal: controller.signal }).result
    await remote.arrived
    controller.abort(new Error('the user left'))

    expect((await finished).stopReason).toBe('aborted')
    expect(remote.requests.map(({ method }) => method)).toEqual(['GET', 'POST'])
    expect(remote.requests[1]?.signal.aborted).toBe(true)
  })

  it('given your own code calling execute, when its signal aborts in flight or was aborted before, then execute rejects with the signal’s reason, and an already aborted signal sends nothing', async () => {
    const remote = slowAgent()
    const { tool } = await connectA2a({ url: 'http://research.test', fetch: remote.fetch })

    const inFlight = new AbortController()
    const reason = new Error('stopped in flight')
    const pending = tool.execute({ message: 'Dig.' }, contextWith(inFlight.signal))
    await remote.arrived
    inFlight.abort(reason)
    // A rejection, not a tool_failed value: a durable journal records an abort, not a failure.
    await expect(pending).rejects.toBe(reason)

    const before = remote.requests.length
    const already = new AbortController()
    const earlier = new Error('already stopped')
    already.abort(earlier)
    await expect(tool.execute({ message: 'Dig.' }, contextWith(already.signal))).rejects.toBe(
      earlier,
    )
    expect(remote.requests).toHaveLength(before)
  })
})
