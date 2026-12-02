// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep the names of a server's tools valid and apart from your own tools.
// The guide's "Failure cases" shows a dotted name refused, then dropped with `include`; this
// file shows the other names lugos refuses, the prefix, and a name shadowing one of yours.
import { defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

describe('keep tool names valid and apart', () => {
  it('FR-MCP3: given a server with a tool named a.b, a prefix making a name longer than 64 characters and a server listing one name twice, when connectMcp lists them, then each rejects with LugosConfigError naming the tool; with a.b dropped by include the other tools connect, a prefix reaching exactly 64 characters is accepted, and a listed publish next to a local publish makes defineAgent throw LugosConfigError', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'reports', version: '1.0.0' })
      server.registerTool('a.b', { description: 'A name MCP allows and lugos does not.' }, () => ({
        content: [],
      }))
      server.registerTool('publish', { description: 'Publishes a report.' }, () => ({
        content: [{ type: 'text', text: 'published' }],
      }))
      return server
    })
    const fetch: Fetch = (input, init) => handler.fetch(new Request(input, init))
    const url = 'http://reports.test/mcp'
    const withoutDotted = { url, fetch, include: (tool: { name: string }) => tool.name !== 'a.b' }

    // lugos never rewrites a name: a.b is refused, and the message names it.
    await expect(connectMcp({ url, fetch })).rejects.toBeInstanceOf(LugosConfigError)
    await expect(connectMcp({ url, fetch })).rejects.toThrow(/a\.b/)

    // The check applies to prefix + name, so the prefix counts in the 64 characters.
    const tooLong = `p${'x'.repeat(57)}_` // 59 characters + publish = 66
    await expect(connectMcp({ ...withoutDotted, prefix: tooLong })).rejects.toThrow(
      `${tooLong}publish`,
    )
    const longest = `p${'x'.repeat(55)}_` // 57 characters + publish = 64
    const fits = await connectMcp({ ...withoutDotted, prefix: longest })
    expect(fits.tools.map(({ name }) => name)).toEqual([`${longest}publish`])
    await fits.close()

    // A server that lists one name twice, written by hand: the SDK server would not.
    const twice: Fetch = async (input, init) => {
      const request = new Request(input, init)
      const text = await request.clone().text()
      const message: { method?: string; id?: unknown } = text === '' ? {} : JSON.parse(text)
      if (message.method !== 'tools/list') return handler.fetch(request)
      const tool = { name: 'twice', inputSchema: { type: 'object' } }
      const result = {
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        tools: [tool, tool],
      }
      return Response.json({ jsonrpc: '2.0', id: message.id, result })
    }
    await expect(connectMcp({ url, fetch: twice })).rejects.toThrow(/twice/)
    await expect(connectMcp({ url, fetch: twice })).rejects.toBeInstanceOf(LugosConfigError)

    // Without a prefix, the server's publish would take the model's calls to your own publish:
    // defineAgent refuses two tools with one name.
    const connection = await connectMcp(withoutDotted)
    expect(connection.tools.map(({ name }) => name)).toEqual(['publish'])
    const local: Tool = {
      name: 'publish',
      description: 'Publishes locally.',
      inputSchema: { type: 'object' },
      effect: 'write',
      execute: () => 'published',
    }
    const define = () =>
      defineAgent({
        name: 'editor',
        model: fakeModel([]),
        tools: [...connection.tools, local],
        budget: { maxSteps: 1 },
      })
    expect(define).toThrow(LugosConfigError)
    expect(define).toThrow(/publish/)
    await connection.close()
  })
})
