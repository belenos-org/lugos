// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: connect to an MCP server and give its tools to an agent.
// The README's "Minimal example" already runs the shortest program (connect, run, close); this
// file shows what the connection gives you and what it refuses. The server is built in process
// with the official server SDK; an application passes its platform's `fetch` and a real URL.
import { type AgentEvent, defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { connectMcp, type Fetch, type McpConnection, type McpOptions } from '@lugos/mcp'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { createMcpHandler, McpServer, type Tool as McpTool } from '@modelcontextprotocol/server'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('connect to an MCP server', () => {
  it('FR-MCP1: given a server listing three tools over two pages, one with an outputSchema, when connectMcp connects with headers and a prefix and a run calls that tool, then the agent gets three prefixed tools with the server’s descriptions (empty when it declares none) and inputSchemas verbatim and no validate, the structuredContent reaches the model unchanged although it does not match the outputSchema, and every request carries the headers read for it', async () => {
    const listed: McpTool[] = [
      {
        name: 'search',
        description: 'Searches the catalogue.',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
      {
        name: 'total',
        description: 'Sums an order.',
        inputSchema: { type: 'object', properties: { order: { type: 'string' } } },
        outputSchema: { type: 'object', properties: { total: { type: 'number' } } },
      },
      // No description: lugos invents none.
      { name: 'ping', inputSchema: { type: 'object' } },
    ]
    const handler = createMcpHandler(() => {
      const server = new McpServer(
        { name: 'catalogue', version: '1.0.0' },
        { capabilities: { tools: {} } },
      )
      // tools/list answers pages of two tools; the cursor is the index of the next tool.
      server.server.setRequestHandler('tools/list', (request) => {
        const start = Number(request.params?.cursor ?? 0)
        const tools = listed.slice(start, start + 2)
        return start + 2 < listed.length ? { tools, nextCursor: String(start + 2) } : { tools }
      })
      return server
    })
    // Answers whose structuredContent does not match total's outputSchema: the SDK server
    // checks its own output, so this tools/call answer is written by hand on the wire.
    const mismatch = { total: 'not a number', extra: true }
    const sent: { method: string | undefined; authorization: string | null }[] = []
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      const text = await request.clone().text()
      const message: { method?: string; id?: unknown } = text === '' ? {} : JSON.parse(text)
      sent.push({ method: message.method, authorization: request.headers.get('authorization') })
      if (message.method !== 'tools/call') return handler.fetch(request)
      const result = { resultType: 'complete', content: [], structuredContent: mismatch }
      return Response.json({ jsonrpc: '2.0', id: message.id, result })
    }

    let reads = 0
    const connection = await connectMcp({
      url: 'http://catalogue.test/mcp',
      fetch,
      headers: () => {
        reads += 1 // read at each request: a rotated token is used without reconnecting
        return { authorization: `Bearer token-${reads}` }
      },
      prefix: 's_',
    })

    expect(connection.tools.map(({ name, description }) => [name, description])).toEqual([
      ['s_search', 'Searches the catalogue.'],
      ['s_total', 'Sums an order.'],
      ['s_ping', ''],
    ])
    expect(connection.tools.map(({ inputSchema }) => inputSchema)).toEqual(
      listed.map(({ inputSchema }) => inputSchema),
    )
    // The server validates the arguments: lugos adds no validate of its own.
    expect(connection.tools.every(({ validate }) => validate === undefined)).toBe(true)
    expect(sent.map(({ method }) => method)).toEqual([
      'server/discover',
      'tools/list',
      'tools/list',
    ])

    const agent = defineAgent({
      name: 'cashier',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 's_total', input: '{"order":"o-1"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Done.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
    })
    const events: AgentEvent[] = []
    for await (const event of agent.run('What is the total of o-1?')) events.push(event)
    await connection.close()

    const results = events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
    expect(results.map(({ name, kind, output }) => [name, kind, output])).toEqual([
      ['s_total', 'value', mismatch],
    ])
    expect(sent.filter(({ method }) => method === 'tools/call')).toHaveLength(1)
    expect(reads).toBe(sent.length)
    expect(sent.map(({ authorization }) => authorization)).toEqual(
      sent.map((_, index) => `Bearer token-${index + 1}`),
    )
  })

  it('given an IdGen and the url given as a URL object, when two connections are made, then every request goes to that URL and each connection tags every JSON-RPC request id with its own lugos-<id>: prefix', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'clock', version: '1.0.0' })
      server.registerTool('now', { description: 'Tells the time.' }, () => ({
        content: [{ type: 'text', text: 'noon' }],
      }))
      return server
    })
    const ids: unknown[] = []
    const urls = new Set<string>()
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      urls.add(request.url)
      const text = await request.clone().text()
      const message: { id?: unknown } = text === '' ? {} : JSON.parse(text)
      if (message.id !== undefined) ids.push(message.id)
      return handler.fetch(request)
    }
    // sequentialIds (from @lugos/testing) makes the prefixes predictable in tests.
    const options = { url: new URL('http://clock.test/mcp'), fetch, ids: sequentialIds('conn-') }

    const first = await connectMcp(options)
    await first.close()
    const second = await connectMcp(options)
    await second.close()

    expect([...urls]).toEqual(['http://clock.test/mcp'])
    expect(ids.length).toBeGreaterThan(2)
    for (const id of ids) expect(String(id)).toMatch(/^lugos-conn-[12]:/)
    expect(ids.some((id) => String(id).startsWith('lugos-conn-1:'))).toBe(true)
    expect(ids.some((id) => String(id).startsWith('lugos-conn-2:'))).toBe(true)
  })

  it('given a closed connection, when a run calls one of its tools, then the model receives a tool_failed error and nothing is sent to the server', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'clock', version: '1.0.0' })
      server.registerTool('now', { description: 'Tells the time.' }, () => ({
        content: [{ type: 'text', text: 'noon' }],
      }))
      return server
    })
    let sent = 0
    const fetch: Fetch = (input, init) => {
      sent += 1
      return handler.fetch(new Request(input, init))
    }
    const connection = await connectMcp({ url: 'http://clock.test/mcp', fetch })
    // close() ends the session: close each connection once its runs are over.
    await connection.close()
    const afterClose = sent

    const agent = defineAgent({
      name: 'late',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'now', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'The server is gone.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
    })
    const events: AgentEvent[] = []
    for await (const event of agent.run('What time is it?')) events.push(event)

    const results = events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
    expect(results.map(({ kind, output }) => [kind, output])).toEqual([
      ['error', { code: 'tool_failed', message: expect.any(String) }],
    ])
    expect(sent).toBe(afterClose)
  })

  it('given options lugos cannot use (maxRounds 0, negative or fractional, a URL that does not parse), when connectMcp is called, then it rejects with LugosConfigError and sends nothing', async () => {
    let sent = 0
    const fetch: Fetch = async () => {
      sent += 1
      return new Response(null, { status: 500 })
    }
    const url = 'http://tools.test/mcp'
    for (const maxRounds of [0, -1, 1.5, Number.NaN]) {
      await expect(connectMcp({ url, fetch, maxRounds })).rejects.toBeInstanceOf(LugosConfigError)
    }
    await expect(connectMcp({ url: 'not a url', fetch })).rejects.toBeInstanceOf(LugosConfigError)
    expect(sent).toBe(0)
  })

  it('given the types of @lugos/mcp, when an application writes its options, then fetch and url are required and the connection holds plain core Tools', () => {
    expectTypeOf<McpConnection['tools']>().toEqualTypeOf<readonly Tool[]>()
    expectTypeOf<McpOptions['fetch']>().toEqualTypeOf<Fetch>()
    expectTypeOf<McpOptions['url']>().toEqualTypeOf<string | URL>()
    expectTypeOf(connectMcp).returns.toEqualTypeOf<Promise<McpConnection>>()
    // There is no default fetch and no default server.
    // @ts-expect-error fetch is required
    const noFetch: McpOptions = { url: 'http://tools.test/mcp' }
    // @ts-expect-error url is required
    const noUrl: McpOptions = { fetch: globalThis.fetch }
    expect([noFetch, noUrl]).toHaveLength(2)
  })
})
