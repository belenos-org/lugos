// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: answer a question a server asks during a tool call (an input-required round).
// The README's "Server questions" program runs the round trip across two connections; this file
// shows what the retry sends the server, and what happens to an answer the form refuses and to
// a state the server no longer accepts.
import { defineAgent, type SerializedRunState, type Tool, type ToolResult } from '@lugos/core'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

type Sent = {
  id?: unknown
  method?: string
  params?: {
    arguments?: unknown
    inputResponses?: unknown
    requestState?: unknown
    _meta?: Record<string, unknown>
  }
}

describe('answer a server’s question', () => {
  it('FR-MCP6: given a server whose tool asks one form question with a requestState S, when the run interrupts, its state goes through JSON and a new connection resumes it approved with content, then the run ends end with the tool’s result, the retry carries inputResponses { <key>: { action: accept, content } }, exactly S and a JSON-RPC id of its own, and the server ran the tool twice', async () => {
    const state = ' eyJub25jZSI6MX0=.sig {"not":"parsed"} ' // opaque: sent back byte for byte
    let ran = 0
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'deployer', version: '1.0.0' })
      server.registerTool('deploy', { description: 'Deploys the release.' }, (ctx) => {
        ran += 1
        const answer = ctx.mcpReq.inputResponses?.confirm
        if (answer === undefined) {
          return {
            resultType: 'input_required',
            inputRequests: {
              confirm: {
                method: 'elicitation/create',
                params: {
                  message: 'Deploy to production?',
                  requestedSchema: {
                    type: 'object',
                    properties: { ok: { type: 'boolean' } },
                    required: ['ok'],
                  },
                },
              },
            },
            requestState: state,
          }
        }
        return { content: [{ type: 'text', text: `deployed: ${JSON.stringify(answer)}` }] }
      })
      return server
    })
    const sent: Sent[] = []
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      const text = await request.clone().text()
      if (text !== '') sent.push(JSON.parse(text))
      return handler.fetch(request)
    }
    // Each process defines the agent over its own connection's tools; the scripted model of
    // the first one calls the tool, the second one's writes the answer.
    const agent = (tools: readonly Tool[], reply: 'call' | 'text') =>
      defineAgent({
        name: 'release',
        model: fakeModel([
          reply === 'call'
            ? [
                { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{"env":"prod"}' },
                { type: 'finish', finishReason: { unified: 'tool-calls' } },
              ]
            : [
                { type: 'text-delta', delta: 'Released.' },
                { type: 'finish', finishReason: { unified: 'stop' } },
              ],
        ]),
        tools,
        budget: { maxSteps: 2 },
      })

    const first = await connectMcp({ url: 'http://deployer.test/mcp', fetch })
    const asked = await agent(first.tools, 'call').run('Ship it.').result
    await first.close()
    expect(asked.stopReason).toBe('interrupted')
    const saved = JSON.stringify(asked.state)

    // Later, maybe in another process: a new connection lists the tools again.
    const restored: SerializedRunState = JSON.parse(saved)
    const [question] = restored.approvals
    expect(question?.elicitation).toEqual({
      message: 'Deploy to production?',
      requestedSchema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
      },
    })
    const second = await connectMcp({ url: 'http://deployer.test/mcp', fetch })
    const results: ToolResult[] = []
    const resumed = agent(second.tools, 'text').run(undefined, {
      resume: restored,
      approvals: { [question?.requestId ?? '']: { answer: 'approved', content: { ok: true } } },
    })
    for await (const event of resumed) if (event.type === 'tool.result') results.push(event.result)
    const result = await resumed.result
    await second.close()

    expect(result.stopReason).toBe('end')
    const accepted = { confirm: { action: 'accept', content: { ok: true } } }
    expect(results.map(({ output }) => output)).toEqual([
      [{ type: 'text', text: `deployed: ${JSON.stringify(accepted.confirm)}` }],
    ])
    expect(ran).toBe(2)
    const [call, retry, ...others] = sent.filter(({ method }) => method === 'tools/call')
    expect(others).toEqual([])
    expect(call?.params).not.toHaveProperty('requestState')
    expect(call?.params).not.toHaveProperty('inputResponses')
    expect(retry?.params?.arguments).toEqual({ env: 'prod' })
    expect(retry?.params?.inputResponses).toEqual(accepted)
    expect(retry?.params?.requestState).toBe(state)
    // MCP 2026-07-28: the retry's id differs from the first request's, across connections too.
    expect(retry?.id).toBeDefined()
    expect(retry?.id).not.toEqual(call?.id)
    // The client declares the form elicitation capability only, on every request.
    for (const { _meta } of sent.flatMap(({ params }) => (params ? [params] : []))) {
      expect(_meta?.['io.modelcontextprotocol/clientCapabilities']).toEqual({
        elicitation: { form: {} },
      })
    }
  })

  it('FR-MCP8: given a resumed approval whose content fails the server’s form (written to the state without the desk), when the run resumes, then the model receives an input_invalid error and no retry is sent', async () => {
    let ran = 0
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'deployer', version: '1.0.0' })
      server.registerTool('deploy', { description: 'Deploys the release.' }, (ctx) => {
        ran += 1
        return ctx.mcpReq.inputResponses === undefined
          ? {
              resultType: 'input_required',
              inputRequests: {
                confirm: {
                  method: 'elicitation/create',
                  params: {
                    message: 'Deploy?',
                    requestedSchema: {
                      type: 'object',
                      properties: { ok: { type: 'boolean' } },
                      required: ['ok'],
                    },
                  },
                },
              },
              requestState: 'kept-by-the-server',
            }
          : { content: [{ type: 'text', text: 'deployed' }] }
      })
      return server
    })
    const fetch: Fetch = (input, init) => handler.fetch(new Request(input, init))
    const connection = await connectMcp({ url: 'http://deployer.test/mcp', fetch })
    const agent = defineAgent({
      name: 'release',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Not deployed.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
    })
    const asked = await agent.run('Ship it.').result
    const requestId = asked.state?.approvals[0]?.requestId ?? ''
    // `@lugos/hitl`'s desk checks the content against the form; written directly, it is checked
    // again before anything is sent.
    const resumed = agent.run(undefined, {
      ...(asked.state && { resume: asked.state }),
      approvals: { [requestId]: { answer: 'approved', content: { ok: 'yes' } } },
    })
    const results: ToolResult[] = []
    for await (const event of resumed) if (event.type === 'tool.result') results.push(event.result)
    await connection.close()

    expect((await resumed.result).stopReason).toBe('end')
    expect(results.map(({ output }) => output)).toEqual([
      expect.objectContaining({ code: 'input_invalid' }),
    ])
    expect(ran).toBe(1)
  })

  it('given a server whose tool asks a question, when the operator denies it with a reason, then the model receives a denied error carrying that reason and the server is not called again', async () => {
    let ran = 0
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'deployer', version: '1.0.0' })
      server.registerTool('deploy', { description: 'Deploys the release.' }, () => {
        ran += 1
        return {
          resultType: 'input_required',
          inputRequests: {
            confirm: {
              method: 'elicitation/create',
              params: {
                message: 'Deploy to production?',
                requestedSchema: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } },
                  required: ['ok'],
                },
              },
            },
          },
          requestState: 'kept-by-the-server',
        }
      })
      return server
    })
    let toolCalls = 0
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      if ((await request.clone().text()).includes('"tools/call"')) toolCalls += 1
      return handler.fetch(request)
    }
    const connection = await connectMcp({ url: 'http://deployer.test/mcp', fetch })
    const agent = defineAgent({
      name: 'release',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Not deployed today.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
    })
    const asked = await agent.run('Ship it.').result
    const requestId = asked.state?.approvals[0]?.requestId ?? ''
    // A denial (or a decline, or a cancel) is not sent to the server: write the reason for the model.
    const resumed = agent.run(undefined, {
      ...(asked.state && { resume: asked.state }),
      approvals: { [requestId]: { answer: 'denied', reason: 'no deploys on Friday' } },
    })
    const results: ToolResult[] = []
    for await (const event of resumed) if (event.type === 'tool.result') results.push(event.result)
    await connection.close()

    expect((await resumed.result).stopReason).toBe('end')
    expect(results.map(({ output }) => output)).toEqual([
      { code: 'denied', message: 'no deploys on Friday' },
    ])
    expect(ran).toBe(1)
    expect(toolCalls).toBe(1)
  })

  it('given a server that refuses the retry because its requestState expired, when the run resumes approved, then the model receives a tool_failed error carrying the server’s text and the run goes on', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'deployer', version: '1.0.0' })
      server.registerTool('deploy', { description: 'Deploys the release.' }, () => ({
        resultType: 'input_required',
        inputRequests: {
          confirm: {
            method: 'elicitation/create',
            params: {
              message: 'Deploy?',
              requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
            },
          },
        },
        requestState: 'short-lived',
      }))
      return server
    })
    // The retry, answered by hand on the wire: a JSON-RPC error, as an expired state gives.
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      const text = await request.clone().text()
      const message: Sent = text === '' ? {} : JSON.parse(text)
      if (message.method !== 'tools/call' || message.params?.requestState === undefined) {
        return handler.fetch(request)
      }
      const error = { code: -32602, message: 'requestState expired, ask again' }
      return Response.json({ jsonrpc: '2.0', id: message.id, error })
    }
    const connection = await connectMcp({ url: 'http://deployer.test/mcp', fetch })
    const agent = defineAgent({
      name: 'release',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'The server forgot the question.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
    })
    const asked = await agent.run('Ship it.').result
    const requestId = asked.state?.approvals[0]?.requestId ?? ''
    const resumed = agent.run(undefined, {
      ...(asked.state && { resume: asked.state }),
      approvals: { [requestId]: { answer: 'approved', content: { ok: true } } },
    })
    const results: ToolResult[] = []
    for await (const event of resumed) if (event.type === 'tool.result') results.push(event.result)
    await connection.close()

    expect((await resumed.result).stopReason).toBe('end')
    expect(results.map(({ kind, output }) => [kind, output])).toEqual([
      [
        'error',
        {
          code: 'tool_failed',
          message: expect.stringContaining('requestState expired, ask again'),
        },
      ],
    ])
  })
})
