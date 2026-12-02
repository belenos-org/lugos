// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: tell an application that its MCP server is unavailable, and rely on an import that does
// nothing on its own.
// The guide's "Failure cases" section shows the mcp_unavailable rejection. `connectMcp` speaks
// MCP 2026-07-28 only, with no fallback: a server that cannot be reached, or that speaks only an
// older version, makes it reject with LugosError code mcp_unavailable. This file imports nothing
// that loads the MCP SDK before `@lugos/mcp`, so the import is observed on its own.
import { LugosError } from '@lugos/core'
// A type-only import is erased: it does not load the package before the import observed below.
import type { Fetch } from '@lugos/mcp'
import { describe, expect, it, vi } from 'vitest'

const url = 'http://mcp.test/mcp'

/**
 * A server written by hand that speaks only MCP 2025-11-25: it completes that version's
 * handshake (`initialize`, then `notifications/initialized`) and lists one tool, so a client
 * that fell back to it would connect. Before the handshake, it refuses every request.
 */
function olderServer() {
  const methods: string[] = []
  const answer = (id: unknown, result: unknown) =>
    Response.json({ jsonrpc: '2.0', id, result }, { headers: { 'mcp-session-id': 'session-1' } })
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const body: { method?: string; id?: unknown } = await request.json()
    methods.push(body.method ?? '')
    const session = request.headers.get('mcp-session-id') === 'session-1'
    if (body.method === 'initialize') {
      return answer(body.id, {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'older', version: '1.0.0' },
      })
    }
    if (session && body.method === 'notifications/initialized') {
      return new Response(null, { status: 202 })
    }
    if (session && body.method === 'tools/list') {
      return answer(body.id, { tools: [{ name: 'old', inputSchema: { type: 'object' } }] })
    }
    const error = { code: -32000, message: 'Bad Request: Server not initialized' }
    return Response.json({ jsonrpc: '2.0', id: null, error }, { status: 400 })
  }
  return { fetch, methods }
}

describe('handle an unavailable server', () => {
  it('FR-MCP9: given a fresh module scope, a server that speaks only 2025-11-25 and an unreachable URL (a fetch that rejects), when @lugos/mcp is imported and connectMcp is called, then the import adds no globalThis key, starts no timer and calls no fetch; both connections reject with LugosError code mcp_unavailable; the only fetch called is the caller’s', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')]
    const globalFetch = vi.spyOn(globalThis, 'fetch')
    try {
      const entry = await import('@lugos/mcp')
      // The import has no side effect, and connectMcp is the package's only runtime export.
      expect(Reflect.ownKeys(globalThis)).toEqual(keys)
      for (const timer of timers) expect(timer).not.toHaveBeenCalled()
      expect(globalFetch).not.toHaveBeenCalled()
      expect(Object.keys(entry)).toEqual(['connectMcp'])
      const { connectMcp } = entry

      const older = olderServer()
      const refused = connectMcp({ url, fetch: older.fetch })
      await expect(refused).rejects.toBeInstanceOf(LugosError)
      await expect(refused).rejects.toMatchObject({ code: 'mcp_unavailable' })
      expect(older.methods.length).toBeGreaterThan(0)
      // Pinned to 2026-07-28: the client never falls back to the 2025-11-25 handshake.
      expect(older.methods).not.toContain('initialize')

      let attempts = 0
      const unreachable: Fetch = async () => {
        attempts += 1
        throw new TypeError('fetch failed: getaddrinfo ENOTFOUND mcp.test')
      }
      const down = connectMcp({ url, fetch: unreachable })
      await expect(down).rejects.toBeInstanceOf(LugosError)
      await expect(down).rejects.toMatchObject({ code: 'mcp_unavailable' })
      expect(attempts).toBeGreaterThan(0)

      // Nothing reaches the network but the caller's URL through the caller's fetch.
      expect(globalFetch).not.toHaveBeenCalled()
    } finally {
      for (const spy of [...timers, globalFetch]) spy.mockRestore()
    }
  })
})
