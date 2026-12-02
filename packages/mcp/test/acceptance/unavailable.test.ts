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
 * Hand-written wire fixture (ADR 0010, section 6): a server that speaks only 2025-11-25, which
 * the server SDK 2.4.0 will not do. It answers `initialize` and refuses every other request of
 * a client that has not initialized, as a 2025-11-25 server does.
 */
function legacyServer() {
  const requests: Request[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    const body: unknown = request.method === 'POST' ? await request.json() : undefined
    if (isRecord(body) && body.method === 'initialize') {
      return Response.json(
        {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'legacy', version: '1.0.0' },
          },
        },
        { headers: { 'mcp-session-id': 'session-1' } },
      )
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
  return { fetch, requests }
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
