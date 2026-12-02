// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The options `connectMcp` refuses, and the tool calls it answers without the model's help.
import { isToolElicitation, LugosConfigError, type Tool, type ToolContext } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import { MCP_URL, scenarioServer, textResult } from '../conformance/in-process-server.ts'

const server = scenarioServer({
  name: 'unit',
  tools: [{ name: 'echo', description: 'Echoes.', inputSchema: { type: 'object' } }],
  call: () => textResult('echoed'),
  // Hand-written wire fixture (ADR 0010, section 6): an `input_required` answer to `tools/call`.
  wire: ({ rpc }) =>
    rpc.method === 'tools/call' && rpc.arguments?.loop === true
      ? Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { resultType: 'input_required', requestState: 'again' },
        })
      : rpc.method === 'tools/call' && rpc.arguments?.ask === true
        ? Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              resultType: 'input_required',
              inputRequests: {
                confirm: {
                  method: 'elicitation/create',
                  params: {
                    mode: 'form',
                    message: 'Sure?',
                    requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
                  },
                },
              },
              requestState: 'state-1',
            },
          })
        : undefined,
})

const context = (): ToolContext => ({
  context: undefined,
  signal: new AbortController().signal,
  step: 1,
  callId: 'call-1',
  idempotencyKey: 'run:1:0',
})

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

async function echo(): Promise<{ tool: Tool; close: () => Promise<void> }> {
  const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch, maxRounds: 3 })
  const [tool] = connection.tools
  if (tool === undefined) throw new Error('no tool listed')
  return { tool, close: () => connection.close() }
}

describe('connectMcp', () => {
  it('refuses a maxRounds that is not a positive integer and a URL that does not parse', async () => {
    for (const maxRounds of [0, -1, 1.5, Number.NaN]) {
      const refused = rejection(connectMcp({ url: MCP_URL, fetch: server.fetch, maxRounds }))
      expect(await refused, String(maxRounds)).toBeInstanceOf(LugosConfigError)
    }
    const badUrl = await rejection(connectMcp({ url: 'not a url', fetch: server.fetch }))
    expect(badUrl).toBeInstanceOf(LugosConfigError)
    expect(server.requests).toEqual([])
  })

  it('accepts a URL object', async () => {
    const connection = await connectMcp({ url: new URL(MCP_URL), fetch: server.fetch })
    expect(connection.tools.map(({ name }) => name)).toEqual(['echo'])
    await connection.close()
  })

  it('answers arguments that are not an object with input_invalid, sending nothing', async () => {
    const { tool, close } = await echo()
    const before = server.calls('tools/call').length
    for (const input of [[1], 'text', null]) {
      expect(await tool.execute(input, context())).toMatchObject({ code: 'input_invalid' })
    }
    expect(server.calls('tools/call').length).toBe(before)
    expect(await tool.execute({}, context())).toEqual([{ type: 'text', text: 'echoed' }])
    await close()
  })

  it('accepts 10 input-required rounds by default, and ends the call tool_failed at the 11th', async () => {
    const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const [tool] = connection.tools
    const before = server.calls('tools/call').length
    const ended = await tool?.execute({ loop: true }, context())
    await connection.close()
    expect(ended).toMatchObject({ code: 'tool_failed' })
    expect(server.calls('tools/call').length - before).toBe(11)
  })

  it('tags each connection’s request ids with an id from the caller’s ids', async () => {
    const before = server.requests.length
    const connection = await connectMcp({
      url: MCP_URL,
      fetch: server.fetch,
      ids: { next: () => 'conn-7' },
    })
    await connection.tools[0]?.execute({}, context())
    await connection.close()
    const sent = server.requests.slice(before).flatMap(({ rpc }) => (rpc.id ? [rpc.id] : []))
    expect(sent.length).toBeGreaterThan(1)
    for (const id of sent) expect(id).toMatch(/^lugos-conn-7:/)
  })

  it('declares only the form elicitation capability, on every request', async () => {
    const before = server.requests.length
    const { tool, close } = await echo()
    await tool.execute({}, context())
    await close()
    const sent = server.requests.slice(before).flatMap(({ rpc }) => (rpc.meta ? [rpc.meta] : []))
    expect(sent.length).toBeGreaterThan(1)
    for (const meta of sent) {
      expect(meta['io.modelcontextprotocol/clientCapabilities']).toEqual({
        elicitation: { form: {} },
      })
    }
  })

  it('turns the server’s form question into a returned ask that carries its requestState', async () => {
    const { tool, close } = await echo()
    const asked = await tool.execute({ ask: true }, context())
    await close()
    expect(isToolElicitation(asked)).toBe(true)
    expect(asked).toMatchObject({
      elicitation: { message: 'Sure?' },
      carry: { requestState: 'state-1', collected: {}, round: 1 },
    })
  })
})
