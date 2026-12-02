// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: follow a server that asks several questions, or asks again, during one tool call, and
// bound how many rounds it may take with `maxRounds`.
// The README's "Server questions (input-required rounds)" section states the rules; the file
// answer-a-server-question.test.ts shows one question answered. Each `input_required` result
// counts as one round; the requests lugos does not answer end the tool call as a value.
import { defineAgent, type JsonValue, type Tool, type ToolResult } from '@lugos/core'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import {
  type CallToolResult,
  createMcpHandler,
  type InputRequiredResult,
  McpServer,
} from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

type Sent = {
  id?: unknown
  method?: string
  params?: { inputResponses?: unknown; requestState?: unknown }
}

/** A form question: MCP's boolean primitive. */
const ask = (message: string) => ({
  method: 'elicitation/create' as const,
  params: {
    mode: 'form' as const,
    message,
    requestedSchema: {
      type: 'object' as const,
      properties: { ok: { type: 'boolean' as const } },
      required: ['ok'],
    },
  },
})

/** A form question with another form: MCP's string enum primitive. */
const pick = (message: string) => ({
  method: 'elicitation/create' as const,
  params: {
    mode: 'form' as const,
    message,
    requestedSchema: {
      type: 'object' as const,
      properties: { region: { type: 'string' as const, enum: ['eu', 'us'] } },
      required: ['region'],
    },
  },
})

/**
 * Connects to a server through `fetch`, runs an agent that calls `deploy` once, and resumes it
 * approved each time it interrupts, as an operator answering every question would: `answer`
 * gives the content for a question's message (by default `{ ok: true }`). Returns the questions
 * asked, what the model received and every tools/call sent.
 */
async function deployAnsweringAll(
  fetch: Fetch,
  {
    maxRounds,
    answer = () => ({ ok: true }),
  }: { maxRounds?: number; answer?: (message: string) => JsonValue } = {},
) {
  const sent: Sent[] = []
  const recording: Fetch = async (input, init) => {
    const request = new Request(input, init)
    const text = await request.clone().text()
    const message: Sent = text === '' ? {} : JSON.parse(text)
    if (message.method === 'tools/call') sent.push(message)
    return fetch(request)
  }
  const connection = await connectMcp({
    url: 'http://deployer.test/mcp',
    fetch: recording,
    ...(maxRounds !== undefined && { maxRounds }),
  })
  const agent = (tools: readonly Tool[]) =>
    defineAgent({
      name: 'release',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Done.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools,
      budget: { maxSteps: 2 },
    })
  const deployer = agent(connection.tools)
  const asked: string[] = []
  const results: ToolResult[] = []
  let run = deployer.run('Ship it.')
  for (;;) {
    for await (const event of run) if (event.type === 'tool.result') results.push(event.result)
    const { stopReason, state } = await run.result
    if (stopReason !== 'interrupted' || state === undefined) {
      expect(stopReason).toBe('end')
      break
    }
    asked.push(...state.approvals.map(({ elicitation }) => elicitation?.message ?? ''))
    const approvals = Object.fromEntries(
      state.approvals.map(({ requestId, elicitation }) => [
        requestId,
        { answer: 'approved' as const, content: answer(elicitation?.message ?? '') },
      ]),
    )
    run = deployer.run(undefined, { resume: state, approvals })
  }
  await connection.close()
  return {
    asked,
    outputs: results.map(({ output }) => output),
    retries: sent.map(({ params }) => ({
      inputResponses: params?.inputResponses,
      requestState: params?.requestState,
    })),
  }
}

/** A server whose deploy tool answers with `answer`, given what the request carries. */
function deployServer(
  answer: (request: {
    inputResponses?: unknown
    requestState?: string
  }) => CallToolResult | InputRequiredResult,
): Fetch {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'deployer', version: '1.0.0' })
    server.registerTool('deploy', { description: 'Deploys the release.' }, (ctx) => {
      const { inputResponses } = ctx.mcpReq
      const requestState = ctx.mcpReq.requestState<string>()
      return answer({ inputResponses, ...(requestState !== undefined && { requestState }) })
    })
    return server
  })
  return (input, init) => handler.fetch(new Request(input, init))
}

/** A server answering tools/call by hand on the wire, for what the SDK server refuses to send. */
function wireServer(result: Record<string, unknown>): Fetch {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'deployer', version: '1.0.0' })
    server.registerTool('deploy', { description: 'Deploys the release.' }, () => ({
      content: [],
    }))
    return server
  })
  return async (input, init) => {
    const request = new Request(input, init)
    const text = await request.clone().text()
    const message: Sent = text === '' ? {} : JSON.parse(text)
    if (message.method !== 'tools/call') return handler.fetch(request)
    return Response.json({ jsonrpc: '2.0', id: message.id, result })
  }
}

const accepted = { action: 'accept', content: { ok: true } }

describe('follow a server’s rounds of questions', () => {
  it('FR-MCP7: given servers answering input_required with two questions at once, a requestState without questions, more rounds than maxRounds, a URL-mode question, a sampling request and a nested form, when runs call them and every interrupt is answered, then two questions interrupt in key order, each answer is checked against its own form and the retry carries each under its own key, the bare requestState is retried at once and counts as a round, and the extra round, the URL mode, the sampling request and the nested form each end the tool call with tool_failed and no interrupt', async () => {
    // Two questions in one result, listed out of key order, each with its own form: one
    // interrupt each, then one retry with each answer under its own question's key.
    const twoQuestions = deployServer(({ inputResponses }) =>
      inputResponses === undefined
        ? {
            resultType: 'input_required',
            inputRequests: { second: pick('Which region?'), first: ask('Deploy?') },
          }
        : { content: [{ type: 'text', text: 'both answered' }] },
    )
    const answers: Record<string, JsonValue> = {
      'Deploy?': { ok: true },
      'Which region?': { region: 'eu' },
    }
    const two = await deployAnsweringAll(twoQuestions, {
      answer: (message) => answers[message] ?? null,
    })
    expect(two.asked).toEqual(['Deploy?', 'Which region?'])
    expect(two.retries).toEqual([
      { inputResponses: undefined, requestState: undefined },
      {
        inputResponses: {
          first: { action: 'accept', content: { ok: true } },
          second: { action: 'accept', content: { region: 'eu' } },
        },
        requestState: undefined,
      },
    ])
    expect(two.outputs).toEqual([[{ type: 'text', text: 'both answered' }]])

    // Each answer is checked against its own question's form: the boolean answer given to the
    // region question ends the tool call with input_invalid, and no retry is sent.
    const mixed = await deployAnsweringAll(twoQuestions, { answer: () => ({ ok: true }) })
    expect(mixed.asked).toEqual(['Deploy?', 'Which region?'])
    expect(mixed.retries).toHaveLength(1)
    expect(mixed.outputs).toEqual([expect.objectContaining({ code: 'input_invalid' })])

    // A requestState and no question: retried at once with it, without interrupt.
    const bare = await deployAnsweringAll(
      deployServer(({ requestState }) =>
        requestState === undefined
          ? { resultType: 'input_required', requestState: 'step-1' }
          : { content: [{ type: 'text', text: 'resumed' }] },
      ),
    )
    expect(bare.asked).toEqual([])
    expect(bare.retries).toEqual([
      { inputResponses: undefined, requestState: undefined },
      { inputResponses: undefined, requestState: 'step-1' },
    ])
    expect(bare.outputs).toEqual([[{ type: 'text', text: 'resumed' }]])

    // maxRounds 2: two input_required results are accepted, the third ends the tool call.
    const endless = await deployAnsweringAll(
      deployServer(({ requestState }) => ({
        resultType: 'input_required',
        requestState: `${requestState ?? ''}+`,
      })),
      { maxRounds: 2 },
    )
    expect(endless.asked).toEqual([])
    expect(endless.retries.map(({ requestState }) => requestState)).toEqual([undefined, '+', '++'])
    expect(endless.outputs).toEqual([expect.objectContaining({ code: 'tool_failed' })])

    const again = await deployAnsweringAll(
      deployServer(() => ({
        resultType: 'input_required',
        inputRequests: { again: ask('Again?') },
      })),
      { maxRounds: 2 },
    )
    expect(again.asked).toEqual(['Again?', 'Again?'])
    expect(again.retries).toEqual([
      { inputResponses: undefined, requestState: undefined },
      { inputResponses: { again: accepted }, requestState: undefined },
      { inputResponses: { again: accepted }, requestState: undefined },
    ])
    expect(again.outputs).toEqual([expect.objectContaining({ code: 'tool_failed' })])

    // What lugos does not answer, written by hand on the wire: the SDK server refuses to send it.
    const unanswered = {
      url: {
        method: 'elicitation/create',
        params: {
          mode: 'url',
          message: 'Sign in',
          url: 'https://example.invalid/login',
          elicitationId: 'e-1',
        },
      },
      sampling: {
        method: 'sampling/createMessage',
        params: {
          messages: [{ role: 'user', content: { type: 'text', text: 'Capital of France?' } }],
          maxTokens: 10,
        },
      },
      nested: {
        method: 'elicitation/create',
        params: {
          message: 'Where?',
          requestedSchema: {
            type: 'object',
            properties: { address: { type: 'object', properties: { city: { type: 'string' } } } },
          },
        },
      },
    }
    for (const [name, request] of Object.entries(unanswered)) {
      const refused = await deployAnsweringAll(
        wireServer({
          resultType: 'input_required',
          inputRequests: { [name]: request },
          requestState: 'kept',
        }),
      )
      expect(refused.asked, name).toEqual([])
      expect(refused.retries, name).toHaveLength(1)
      expect(refused.outputs, name).toEqual([{ code: 'tool_failed', message: expect.any(String) }])
    }
  })

  it('given a server that keeps answering input_required and no maxRounds, when a run calls its tool, then lugos sends 10 rounds and the 11th input_required ends the tool call with tool_failed', async () => {
    const endless = await deployAnsweringAll(
      wireServer({ resultType: 'input_required', requestState: 'again' }),
    )
    expect(endless.asked).toEqual([])
    expect(endless.retries).toHaveLength(11)
    expect(endless.outputs).toEqual([expect.objectContaining({ code: 'tool_failed' })])
  })
})
