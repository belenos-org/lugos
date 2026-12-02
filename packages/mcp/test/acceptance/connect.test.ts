// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Connecting to a server and listing its tools (ADR 0010, section 2): FR-MCP1 and FR-MCP3,
// against the official server SDK behind the caller's `fetch`, or a hand-written wire fixture
// where that SDK will not produce the behaviour (section 6).
import { defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import type { Tool as McpTool } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import {
  MCP_URL,
  type Recorded,
  scenarioServer,
  textResult,
  toolResultsIn,
} from '../conformance/in-process-server.ts'
import { callTurn, runAgent, textTurn } from '../conformance/runs.ts'

const object = { type: 'object' } as const

const LISTED: readonly McpTool[] = [
  {
    name: 'search',
    description: 'Searches the catalogue.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What to look for.' } },
      required: ['query'],
    },
  },
  {
    name: 'total',
    title: 'Order total',
    description: 'Sums an order.',
    inputSchema: { type: 'object', properties: { order: { type: 'string' } } },
    outputSchema: {
      type: 'object',
      properties: { total: { type: 'number' } },
      required: ['total'],
    },
  },
  { name: 'ping', description: 'Answers pong.', inputSchema: object },
]

/** A `structuredContent` that does not match `total`'s `outputSchema`. */
const MISMATCH = { total: 'not a number', extra: true }

/**
 * Hand-written wire fixture (ADR 0010, section 6): the SDK server validates its own output, so
 * the mismatching `structuredContent` comes from this answer to `tools/call`.
 */
const mismatching = ({ rpc }: Recorded): Response | undefined =>
  rpc.method === 'tools/call'
    ? Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { resultType: 'complete', content: [], structuredContent: MISMATCH },
      })
    : undefined

/** The error `promise` rejects with; fails when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

/** Asserts that `error` is a `LugosConfigError` whose message names `tool`. */
function expectConfigError(error: unknown, tool: string) {
  expect(error).toBeInstanceOf(LugosConfigError)
  expect(error instanceof Error ? error.message : '').toContain(tool)
}

describe('connecting and listing', () => {
  it('FR-MCP1: given the server with three tools over two pages of tools/list, one with outputSchema, when connectMcp({ url, fetch, headers, prefix: "s_" }) connects, then a run calls the tool with outputSchema against a hand-written server returning a structuredContent that does not match it, then it resolves with three Tools named s_<name>, each with the server’s description and its inputSchema deep-equal to the listed one, no validate; the mismatching structuredContent reaches the model unchanged, as a value; the recorded requests are the discovery and the listing pages, each with the headers callback’s values, the callback read once per request', async () => {
    const server = scenarioServer({
      name: 'catalogue',
      tools: LISTED,
      pageSize: 2,
      call: () => textResult('unused'),
      wire: mismatching,
    })
    let reads = 0
    const headers = () => {
      reads += 1
      return { authorization: `Bearer token-${reads}`, 'x-tenant': 'acme' }
    }

    const connection = await connectMcp({
      url: MCP_URL,
      fetch: server.fetch,
      headers,
      prefix: 's_',
    })
    const discovery = [...server.requests]

    expect(connection.tools.map(({ name }) => name)).toEqual(['s_search', 's_total', 's_ping'])
    expect(connection.tools.map(({ description }) => description)).toEqual(
      LISTED.map(({ description }) => description),
    )
    expect(connection.tools.map(({ inputSchema }) => inputSchema)).toEqual(
      LISTED.map(({ inputSchema }) => inputSchema),
    )
    expect(connection.tools.map(({ validate }) => validate)).toEqual([
      undefined,
      undefined,
      undefined,
    ])
    expect(discovery.map(({ rpc }) => rpc.method)).toEqual([
      'server/discover',
      'tools/list',
      'tools/list',
    ])
    expect(discovery.map(({ rpc }) => rpc.params.cursor)).toEqual([undefined, undefined, '2'])

    const run = await runAgent(connection.tools, [
      callTurn([{ name: 's_total', arguments: { order: 'o-1' } }]),
      textTurn('Done.'),
    ])
    await connection.close()

    expect(run.result.stopReason).toBe('end')
    expect(toolResultsIn(run.model.requests[1])).toEqual([
      { type: 'tool-result', callId: 'call-1', name: 's_total', kind: 'value', output: MISMATCH },
    ])
    expect(server.calls('tools/call').map(({ rpc }) => rpc.name)).toEqual(['total'])
    expect(reads).toBe(server.requests.length)
    expect(server.requests.map(({ headers }) => headers.get('authorization'))).toEqual(
      server.requests.map((_, index) => `Bearer token-${index + 1}`),
    )
    expect(server.requests.every(({ headers }) => headers.get('x-tenant') === 'acme')).toBe(true)
  })

  it('FR-MCP3: given a server with a tool named a.b; the same with include dropping a.b; a prefix making a name longer than 64; a hand-written server listing one name twice, when connectMcp lists them, then the invalid, too-long and duplicate names reject with LugosConfigError naming the tool; with a.b dropped, the connection resolves with the other tools; a listed publish combined without prefix with a local publish makes defineAgent throw LugosConfigError', async () => {
    const dotted = scenarioServer({
      name: 'dotted',
      tools: [
        { name: 'a.b', description: 'A dotted name.', inputSchema: object },
        { name: 'publish', description: 'Publishes.', inputSchema: object },
      ],
      call: () => textResult('ok'),
    })
    expectConfigError(await rejection(connectMcp({ url: MCP_URL, fetch: dotted.fetch })), 'a.b')

    const seen: string[] = []
    const kept = await connectMcp({
      url: MCP_URL,
      fetch: dotted.fetch,
      include: (tool) => {
        seen.push(tool.name)
        return tool.name !== 'a.b'
      },
    })
    expect(seen).toEqual(['a.b', 'publish'])
    expect(kept.tools.map(({ name }) => name)).toEqual(['publish'])

    const long = `p${'x'.repeat(57)}_`
    const tooLong = rejection(
      connectMcp({
        url: MCP_URL,
        fetch: dotted.fetch,
        prefix: long,
        include: (tool) => tool.name !== 'a.b',
      }),
    )
    expectConfigError(await tooLong, `${long}publish`)

    // Hand-written wire fixture (ADR 0010, section 6): a listing that names one tool twice.
    const twice = scenarioServer({
      name: 'twice',
      tools: [],
      call: () => textResult('ok'),
      wire: ({ rpc }) =>
        rpc.method === 'tools/list'
          ? Response.json({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                resultType: 'complete',
                ttlMs: 0,
                cacheScope: 'private',
                tools: [
                  { name: 'twice', description: 'First.', inputSchema: object },
                  { name: 'twice', description: 'Second.', inputSchema: object },
                ],
              },
            })
          : undefined,
    })
    expectConfigError(await rejection(connectMcp({ url: MCP_URL, fetch: twice.fetch })), 'twice')

    const local: Tool = {
      name: 'publish',
      description: 'Publishes locally.',
      inputSchema: object,
      effect: 'write',
      execute: () => 'published',
    }
    const shadowing = () =>
      defineAgent({
        name: 'assistant',
        model: fakeModel([]),
        tools: [...kept.tools, local],
        budget: { maxSteps: 1 },
      })
    expect(shadowing).toThrow(LugosConfigError)
    expect(shadowing).toThrow(/publish/)
    await kept.close()
  })
})
