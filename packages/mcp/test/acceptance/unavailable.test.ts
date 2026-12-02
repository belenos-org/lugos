// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Importing the package and failing to connect (ADR 0010, section 2): FR-MCP9, in a module
// scope of its own. This file imports nothing that loads the MCP SDK before the package, so the
// globals it reads before the import are those of a scope where the SDK was never loaded.
import { LugosError } from '@lugos/core'
import { describe, expect, it, vi } from 'vitest'

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

const URL_ = 'http://mcp.test/mcp'

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Hand-written wire fixture (ADR 0010, section 6): a working server that speaks only 2025-11-25,
 * which the server SDK 2.4.0 will not do. It completes the 2025-11-25 handshake (`initialize`,
 * then `notifications/initialized`) and then lists one tool, so a client that fell back to that
 * handshake would connect; before it, every request is refused, as a 2025-11-25 server does.
 */
function legacyServer() {
  const requests: Request[] = []
  const methods: string[] = []
  const answer = (id: unknown, result: unknown) =>
    Response.json({ jsonrpc: '2.0', id, result }, { headers: { 'mcp-session-id': 'session-1' } })
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const body: unknown = await request.json()
    const method = isRecord(body) && typeof body.method === 'string' ? body.method : ''
    methods.push(method)
    const id = isRecord(body) ? body.id : null
    const session = request.headers.get('mcp-session-id') === 'session-1'
    if (method === 'initialize') {
      return answer(id, {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'legacy', version: '1.0.0' },
      })
    }
    if (session && method === 'notifications/initialized')
      return new Response(null, { status: 202 })
    if (session && method === 'tools/list') {
      return answer(id, { tools: [{ name: 'old', inputSchema: { type: 'object' } }] })
    }
    return Response.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Bad Request: Server not initialized' },
      },
      { status: 400 },
    )
  }
  return { fetch, requests, methods }
}

/** The error `promise` rejects with; fails when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

describe('import and unavailable servers', () => {
  it('FR-MCP9: given a fresh module scope, a hand-written server that speaks only 2025-11-25 and an unreachable URL (a fetch that rejects), when @lugos/mcp is imported and connectMcp is called, then the import adds no globalThis key, starts no timer and calls no fetch; both connections reject with LugosError code mcp_unavailable; the only fetch called is the caller’s', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')]
    const globalFetch = vi.spyOn(globalThis, 'fetch')
    try {
      const { connectMcp } = await import('../../src/index.ts')
      expect(Reflect.ownKeys(globalThis)).toEqual(keys)
      for (const timer of timers) expect(timer).not.toHaveBeenCalled()
      expect(globalFetch).not.toHaveBeenCalled()

      const legacy = legacyServer()
      const old = await rejection(connectMcp({ url: URL_, fetch: legacy.fetch }))
      expect(old).toBeInstanceOf(LugosError)
      expect(old).toMatchObject({ code: 'mcp_unavailable' })
      expect(legacy.requests.length).toBeGreaterThan(0)
      // Pinned to 2026-07-28: the client never falls back to the 2025-11-25 handshake.
      expect(legacy.methods).not.toContain('initialize')

      let attempts = 0
      const unreachable: Fetch = async () => {
        attempts += 1
        throw new TypeError('fetch failed: getaddrinfo ENOTFOUND mcp.test')
      }
      const down = await rejection(connectMcp({ url: URL_, fetch: unreachable }))
      expect(down).toBeInstanceOf(LugosError)
      expect(down).toMatchObject({ code: 'mcp_unavailable' })
      expect(attempts).toBeGreaterThan(0)

      expect(globalFetch).not.toHaveBeenCalled()
    } finally {
      for (const spy of [...timers, globalFetch]) spy.mockRestore()
    }
  })
})
