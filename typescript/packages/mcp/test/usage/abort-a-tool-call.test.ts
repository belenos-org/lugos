// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: stop a run while a server's tool call is in flight.
import { defineAgent } from '@lugos/core'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

describe('stop a run during a server’s tool call', () => {
  it('FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is aborted, then the tools/call request’s signal is aborted and the run ends aborted', async () => {
    let started = () => {}
    const inFlight = new Promise<void>((resolve) => {
      started = resolve
    })
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'slow', version: '1.0.0' })
      server.registerTool('slow', { description: 'Never answers.' }, () => {
        started()
        return new Promise(() => {})
      })
      return server
    })
    const toolCalls: Request[] = []
    // Like the platform's fetch, this one rejects with the signal's reason once the request aborts.
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      if ((await request.clone().text()).includes('"tools/call"')) toolCalls.push(request)
      return new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason))
        handler.fetch(request).then(resolve, reject)
      })
    }
    const connection = await connectMcp({ url: 'http://slow.test/mcp', fetch })
    const agent = defineAgent({
      name: 'waiter',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'slow', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
    })
    const controller = new AbortController()
    // Reading `result` starts the run; abort once the server holds the tool call.
    const result = agent.run('Wait.', { signal: controller.signal }).result
    await inFlight
    controller.abort()

    expect((await result).stopReason).toBe('aborted')
    expect(toolCalls).toHaveLength(1)
    expect(toolCalls[0]?.signal.aborted).toBe(true)
    await connection.close()
  })
})
