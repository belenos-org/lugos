// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make sure requests and credentials go only to the server URL you gave.
// The guide's "Failure cases" section says it: no redirect is followed, on the server's origin or
// elsewhere, so a 3xx answer cannot carry a request and its `authorization` header to a URL you
// did not name. At connection the redirect is an unavailable server; during a tool call the model
// receives a tool_failed error. The `fetch` below behaves as a platform's for each redirect mode,
// so a client that asked it to follow, or followed by itself, would send a second request.
import { defineAgent, LugosError, type ToolResult } from '@lugos/core'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

const url = 'http://tickets.test/mcp'
const redirects = [
  // A same-origin 307 keeps the method and the body: a client allowed to follow it re-POSTs.
  { status: 307, location: 'http://tickets.test/mcp/v2' },
  { status: 302, location: 'http://elsewhere.test/mcp' },
]

type Sent = { readonly url: string; readonly method: string; readonly authorization: string }

/**
 * A server listing one tool, `open`, behind a `fetch` that answers the JSON-RPC method
 * `redirected` with `status` to `location`, as a platform's `fetch` does for the request's
 * redirect mode: `manual` returns the 3xx, `error` rejects, `follow` sends the request again
 * to the target, which the same server answers. Every request is recorded.
 */
function redirecting(redirected: string, status: number, location: string) {
  const handler = createMcpHandler(() => {
    const server = new McpServer(
      { name: 'tickets', version: '1.0.0' },
      { capabilities: { tools: {} } },
    )
    server.server.setRequestHandler('tools/list', () => ({
      tools: [{ name: 'open', inputSchema: { type: 'object' } }],
    }))
    server.server.setRequestHandler('tools/call', () => ({
      content: [{ type: 'text' as const, text: 'ticket 42 opened' }],
    }))
    return server
  })
  const sent: Sent[] = []
  const fetch: Fetch = async (input, init) => {
    let request = new Request(input, init)
    for (;;) {
      const text = await request.clone().text()
      const method: string = text === '' ? request.method : (JSON.parse(text).method ?? '')
      const authorization = request.headers.get('authorization') ?? ''
      sent.push({ url: request.url, method, authorization })
      if (request.url !== url || method !== redirected) return handler.fetch(request)
      if (request.redirect === 'error') throw new TypeError('fetch failed: redirect mode is error')
      const answer = new Response(null, { status, headers: { location } })
      if (request.redirect === 'manual') return answer
      request = new Request(location, request)
    }
  }
  return { fetch, sent }
}

describe('refuse a redirect', () => {
  it('given a server answering its first request with a same-origin 307 or a cross-origin 302, when connectMcp connects with credentials, then it rejects with LugosError code mcp_unavailable naming the redirect, and no second request is sent', async () => {
    for (const { status, location } of redirects) {
      const server = redirecting('server/discover', status, location)
      const connecting = connectMcp({
        url,
        fetch: server.fetch,
        headers: () => ({ authorization: 'Bearer secret' }),
      })
      const error = await connecting.then(
        (): unknown => {
          throw new Error(`a ${status} was followed`)
        },
        (refused: unknown) => refused,
      )
      expect(error, `${status}`).toBeInstanceOf(LugosError)
      expect(error, `${status}`).toMatchObject({ code: 'mcp_unavailable' })
      expect(String(error)).toContain(`HTTP ${status}, a redirect lugos does not follow`)
      expect(server.sent, `${status}`).toEqual([
        { url, method: 'server/discover', authorization: 'Bearer secret' },
      ])
    }
  })

  it('given a connected server answering a tools/call with a same-origin 307 or a cross-origin 302, when a run calls its tool, then the model receives a tool_failed error naming the redirect, the run goes on, and the tools/call is sent once, to the server URL only', async () => {
    for (const { status, location } of redirects) {
      const server = redirecting('tools/call', status, location)
      const connection = await connectMcp({
        url,
        fetch: server.fetch,
        headers: () => ({ authorization: 'Bearer secret' }),
      })
      const agent = defineAgent({
        name: 'helpdesk',
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'c1', name: 'open', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          [
            { type: 'text-delta', delta: 'The ticket could not be opened.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        tools: connection.tools,
        budget: { maxSteps: 2 },
      })
      const results: ToolResult[] = []
      for await (const event of agent.run('Open a ticket.')) {
        if (event.type === 'tool.result') results.push(event.result)
      }
      await connection.close()

      expect(
        results.map(({ kind, output }) => [kind, output]),
        `${status}`,
      ).toEqual([
        [
          'error',
          {
            code: 'tool_failed',
            message: expect.stringContaining(`HTTP ${status}, a redirect lugos does not follow`),
          },
        ],
      ])
      const calls = server.sent.filter(({ method }) => method === 'tools/call')
      expect(calls, `${status}`).toEqual([
        { url, method: 'tools/call', authorization: 'Bearer secret' },
      ])
      expect(server.sent.every((request) => request.url === url)).toBe(true)
    }
  })
})
