// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: read what a server's tool calls give the model, results and failures alike.
// The guide's "Failure cases" shows an `isError` result and a denied tool call; this file shows
// each kind of result the model receives, as a value: once connected, nothing throws.
import { defineAgent, type ToolResult } from '@lugos/core'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

describe('read what the model receives from a server’s tools', () => {
  it('FR-MCP4: given tools returning structuredContent, only content, isError: true, and one whose server handler throws, when a run calls them, then the model receives the structured content, the content array, a tool_failed error with the isError text, and a tool_failed error with the handler’s error message, and the run ends end', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer(
        { name: 'shop', version: '1.0.0' },
        { capabilities: { tools: {} } },
      )
      const answers = {
        structured: () => ({
          content: [{ type: 'text' as const, text: '{"total":3}' }],
          structuredContent: { total: 3 },
        }),
        plain: () => ({ content: [{ type: 'text' as const, text: 'three items' }] }),
        failing: () => ({
          content: [{ type: 'text' as const, text: 'quota exceeded' }],
          isError: true,
        }),
        throwing: () => {
          throw new Error('the handler broke')
        },
      }
      const names = Object.keys(answers)
      server.server.setRequestHandler('tools/list', () => ({
        tools: names.map((name) => ({ name, inputSchema: { type: 'object' } })),
      }))
      // A handler that throws answers with a JSON-RPC error: a protocol error for the client.
      server.server.setRequestHandler('tools/call', ({ params }) =>
        params.name === 'structured'
          ? answers.structured()
          : params.name === 'plain'
            ? answers.plain()
            : params.name === 'failing'
              ? answers.failing()
              : answers.throwing(),
      )
      return server
    })
    let calls = 0
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      if ((await request.clone().text()).includes('"tools/call"')) calls += 1
      return handler.fetch(request)
    }
    const connection = await connectMcp({ url: 'http://shop.test/mcp', fetch })
    const agent = defineAgent({
      name: 'shopper',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'structured', input: '{}' },
          { type: 'tool-call', callId: 'c2', name: 'plain', input: '{}' },
          { type: 'tool-call', callId: 'c3', name: 'failing', input: '{}' },
          { type: 'tool-call', callId: 'c4', name: 'throwing', input: '{}' },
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
    const results: ToolResult[] = []
    let stopReason = ''
    for await (const event of agent.run('Check the cart.')) {
      if (event.type === 'tool.result') results.push(event.result)
      if (event.type === 'run.finished') stopReason = event.stopReason
    }
    await connection.close()

    expect(stopReason).toBe('end')
    expect(calls).toBe(4)
    expect(results.map(({ name, kind }) => [name, kind])).toEqual([
      ['structured', 'value'],
      ['plain', 'value'],
      ['failing', 'error'],
      ['throwing', 'error'],
    ])
    expect(results.map(({ output }) => output).slice(0, 3)).toEqual([
      { total: 3 },
      [{ type: 'text', text: 'three items' }],
      { code: 'tool_failed', message: 'quota exceeded' },
    ])
    expect(results[3]?.output).toMatchObject({
      code: 'tool_failed',
      message: expect.stringContaining('the handler broke'),
    })
  })

  it('given a model that calls a tool with arguments that are not a JSON object, when the run executes it, then the model receives an input_invalid error and nothing is sent to the server; an object reaches the handler of a tool registered with an input schema as its arguments', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'echo', version: '1.0.0' })
      // A tool with an input schema: the model's input reaches the handler as its arguments.
      const inputSchema = fromJsonSchema<{ readonly text?: string }>({
        type: 'object',
        properties: { text: { type: 'string' } },
      })
      server.registerTool('echo', { description: 'Echoes.', inputSchema }, ({ text }) => ({
        content: [{ type: 'text', text: text ?? 'echoed' }],
      }))
      return server
    })
    let calls = 0
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      if ((await request.clone().text()).includes('"tools/call"')) calls += 1
      return handler.fetch(request)
    }
    const connection = await connectMcp({ url: 'http://echo.test/mcp', fetch })
    const agent = defineAgent({
      name: 'echoer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'echo', input: '[1]' },
          { type: 'tool-call', callId: 'c2', name: 'echo', input: '"text"' },
          { type: 'tool-call', callId: 'c3', name: 'echo', input: 'null' },
          { type: 'tool-call', callId: 'c4', name: 'echo', input: '{"text":"ping"}' },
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
    const results: ToolResult[] = []
    for await (const event of agent.run('Echo.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }
    await connection.close()

    expect(results.map(({ output }) => output)).toEqual([
      { code: 'input_invalid', message: 'the arguments must be an object' },
      { code: 'input_invalid', message: 'the arguments must be an object' },
      { code: 'input_invalid', message: 'the arguments must be an object' },
      [{ type: 'text', text: 'ping' }],
    ])
    expect(calls).toBe(1)
    // The model saw the schema the server declared.
    expect(connection.tools[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { text: { type: 'string' } },
    })
  })

  it('given isError results with several text parts and with an image only, when a run calls them, then the model receives tool_failed errors whose message is the text parts on separate lines, or a fixed message when there is no text', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'render', version: '1.0.0' })
      server.registerTool('texts', { description: 'Fails with two texts.' }, () => ({
        content: [
          { type: 'text', text: 'first' },
          { type: 'image', data: '', mimeType: 'image/png' },
          { type: 'text', text: 'second' },
        ],
        isError: true,
      }))
      server.registerTool('image', { description: 'Fails with an image.' }, () => ({
        content: [{ type: 'image', data: '', mimeType: 'image/png' }],
        isError: true,
      }))
      return server
    })
    const fetch: Fetch = (input, init) => handler.fetch(new Request(input, init))
    const connection = await connectMcp({ url: 'http://render.test/mcp', fetch })
    const agent = defineAgent({
      name: 'renderer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'texts', input: '{}' },
          { type: 'tool-call', callId: 'c2', name: 'image', input: '{}' },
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
    const results: ToolResult[] = []
    for await (const event of agent.run('Render.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }
    await connection.close()

    expect(results.map(({ kind, output }) => [kind, output])).toEqual([
      ['error', { code: 'tool_failed', message: 'first\nsecond' }],
      ['error', { code: 'tool_failed', message: 'the MCP tool reported an error' }],
    ])
  })
})
