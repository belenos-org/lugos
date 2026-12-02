// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: send credentials to the remote agent, and rotate them without reconnecting.
// Guide: docs/guides/a2a.md, "The steps" (step 2). The `headers` callback is read at each
// request, the card's included, so a rotated token is used at once. `A2A-Version` and
// `Content-Type` are set by lugos: returning either, in any case, is refused.
import { connectA2a, type Fetch } from '@lugos/a2a'
import { defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'weather',
  supportedInterfaces: [
    { url: 'http://weather.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}

/** A remote agent that records the `authorization` header of each request. */
function remoteAgent() {
  const seen: { method: string; authorization: string | null }[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    seen.push({ method: request.method, authorization: request.headers.get('authorization') })
    if (request.method === 'GET') return Response.json(card)
    const { id }: { id: unknown } = await request.json()
    const task = {
      id: 'task-1',
      contextId: 'context-1',
      status: { state: 'TASK_STATE_COMPLETED' },
      artifacts: [{ artifactId: 'a', parts: [{ text: 'Sunny.' }] }],
    }
    return Response.json({ jsonrpc: '2.0', id, result: { task } })
  }
  return { fetch, seen }
}

/** Runs an assistant that calls `tool` once: the tool result the model got. */
async function callOnce(tool: Tool) {
  const agent = defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'weather', input: '{"message":"Lyon?"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Done.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 2 },
  })
  const results: { kind: string; output: unknown }[] = []
  for await (const event of agent.run('Weather in Lyon?')) {
    if (event.type === 'tool.result') results.push(event.result)
  }
  return results
}

describe('send credentials with each request', () => {
  it('given a headers callback whose token rotates, when connecting and calling the tool twice, then each request carries the token read for it', async () => {
    const remote = remoteAgent()
    let reads = 0
    const { tool } = await connectA2a({
      url: 'http://weather.test',
      fetch: remote.fetch,
      headers: () => ({ authorization: `Bearer token-${++reads}` }),
    })
    await callOnce(tool)
    await callOnce(tool)
    expect(remote.seen).toEqual([
      { method: 'GET', authorization: 'Bearer token-1' },
      { method: 'POST', authorization: 'Bearer token-2' },
      { method: 'POST', authorization: 'Bearer token-3' },
    ])
  })

  it('given headers returning A2A-Version or Content-Type, when connectA2a connects, then it rejects with LugosConfigError naming the header and sends nothing', async () => {
    for (const name of ['A2A-Version', 'Content-Type', 'content-type']) {
      const remote = remoteAgent()
      const error = await connectA2a({
        url: 'http://weather.test',
        fetch: remote.fetch,
        headers: () => ({ [name]: 'x' }),
      }).then(
        () => expect.fail(`${name} was accepted`),
        (refused: unknown) => refused,
      )
      expect(error, name).toBeInstanceOf(LugosConfigError)
      expect(String(error), name).toContain(name)
      expect(remote.seen).toEqual([])
    }
  })

  it('given a headers callback that returns a reserved header after connection, when the model calls the tool, then the tool call ends tool_failed naming it and no message is sent', async () => {
    const remote = remoteAgent()
    let reads = 0
    const headers = (): Record<string, string> => (++reads === 1 ? {} : { 'a2a-version': '0.3' })
    const { tool } = await connectA2a({ url: 'http://weather.test', fetch: remote.fetch, headers })
    const [result] = await callOnce(tool)
    expect(result).toMatchObject({
      kind: 'error',
      output: { code: 'tool_failed', message: expect.stringContaining('a2a-version') },
    })
    expect(remote.seen.map(({ method }) => method)).toEqual(['GET'])
  })
})
