// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a listed tool's `execute` gives the model (ADR 0010, section 2): FR-MCP4 and FR-MCP5,
// against the official server SDK behind the caller's `fetch`.
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import type { CallToolResult, Tool as McpTool } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import {
  MCP_URL,
  scenarioServer,
  textResult,
  toolResultsIn,
} from '../conformance/in-process-server.ts'
import { callTurn, runAgent, textTurn } from '../conformance/runs.ts'

const listed = (name: string): McpTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
})

const ANSWERS: Readonly<Record<string, () => CallToolResult>> = {
  structured: () => ({
    content: [{ type: 'text', text: '{"total":3}' }],
    structuredContent: { total: 3 },
  }),
  plain: () => textResult('three items'),
  failing: () => ({ content: [{ type: 'text', text: 'quota exceeded' }], isError: true }),
  throwing: () => {
    throw new Error('the handler broke')
  },
}

describe('executing listed tools', () => {
  it('FR-MCP4: given an agent with the listed tools and a script calling one returning structuredContent, one returning only content, one returning isError: true, and one whose server handler throws, when the run executes them, then the model’s next request holds the structured content, then the content array, then a tool_failed error with the server’s text, then a tool_failed error; the run ends end; nothing throws', async () => {
    const server = scenarioServer({
      name: 'results',
      tools: Object.keys(ANSWERS).map(listed),
      call: (name) => {
        const answer = ANSWERS[name]
        if (answer === undefined) throw new Error(`no tool ${name}`)
        return answer()
      },
    })
    const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const run = await runAgent(connection.tools, [
      callTurn(Object.keys(ANSWERS).map((name) => ({ name, arguments: {} }))),
      textTurn('Done.'),
    ])
    await connection.close()

    expect(run.result.stopReason).toBe('end')
    const results = toolResultsIn(run.model.requests[1])
    expect(results.map(({ name, kind }) => [name, kind])).toEqual([
      ['structured', 'value'],
      ['plain', 'value'],
      ['failing', 'error'],
      ['throwing', 'error'],
    ])
    expect(results.slice(0, 3).map(({ output }) => output)).toEqual([
      { total: 3 },
      [{ type: 'text', text: 'three items' }],
      { code: 'tool_failed', message: 'quota exceeded' },
    ])
    expect(results[3]?.output).toMatchObject({ code: 'tool_failed' })
    expect(server.calls('tools/call').map(({ rpc }) => rpc.name)).toEqual(Object.keys(ANSWERS))
  })

  it('FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is aborted, then the tools/call request’s signal is aborted and the run ends aborted', async () => {
    let finish = (_result: CallToolResult) => {}
    let begin = () => {}
    const started = new Promise<void>((resolve) => {
      begin = resolve
    })
    const server = scenarioServer({
      name: 'slow',
      tools: [listed('slow')],
      call: () => {
        begin()
        return new Promise((resolve) => {
          finish = resolve
        })
      },
    })
    const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const controller = new AbortController()
    const agent = defineAgent({
      name: 'assistant',
      model: fakeModel([callTurn([{ name: 'slow', arguments: {} }]), textTurn('Never.')]),
      tools: connection.tools,
      budget: { maxSteps: 2 },
      clock: fixedClock(0),
      ids: sequentialIds('ab-'),
    })
    const run = agent.run('Wait.', { signal: controller.signal })
    const result = run.result
    await started
    controller.abort()

    expect((await result).stopReason).toBe('aborted')
    const [call, ...others] = server.calls('tools/call')
    expect(others).toEqual([])
    expect(call?.request.signal.aborted).toBe(true)
    finish(textResult('too late'))
    await connection.close()
  })
})
