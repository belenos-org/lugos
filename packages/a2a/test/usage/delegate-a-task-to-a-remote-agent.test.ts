// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let the model delegate a task to a remote agent and read its reply.
// Guide: docs/guides/a2a.md, "A complete program" and "The steps" (step 6). Each tool call sends
// one blocking `SendMessage`; a completed task, or a direct message, becomes the tool's value,
// which reaches the model in a `tool` part as untrusted content. The remote agent here is a
// function answering `Request`s in process.
import { connectA2a } from '@lugos/a2a'
import { defineAgent, type JsonValue, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'weather',
  description: 'Answers questions about the weather.',
  supportedInterfaces: [
    {
      url: 'http://weather.test/a2a',
      protocolBinding: 'JSONRPC',
      protocolVersion: '1.0',
      tenant: 'team-blue', // sent with every message
    },
  ],
}

/** What the remote agent received with one `SendMessage`. */
type Received = {
  readonly method: string
  readonly version: string | null
  readonly tenant: unknown
  readonly message: unknown
}

/** A remote agent that answers every `SendMessage` with `result`, and what it received. */
function remoteAgent(result: object) {
  const received: Received[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    if (request.method === 'GET') return Response.json(card) // /.well-known/agent-card.json
    const body: { id: unknown; method: string; params: { tenant?: unknown; message: unknown } } =
      await request.json()
    received.push({
      method: body.method,
      version: request.headers.get('A2A-Version'),
      tenant: body.params.tenant,
      message: body.params.message,
    })
    return Response.json({ jsonrpc: '2.0', id: body.id, result })
  }
  return { fetch, received }
}

/** An assistant whose model asks `tool` about Lyon once, then answers. */
const assistant = (tool: Tool) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: tool.name, input: '{"message":"Lyon today?"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Sunny in Lyon.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 2 },
  })

/** Runs the assistant over a remote agent answering `result`: the tool's value, and the run. */
async function delegate(result: object) {
  const remote = remoteAgent(result)
  const { tool } = await connectA2a({ url: 'http://weather.test', fetch: remote.fetch })
  const outputs: JsonValue[] = []
  const run = assistant(tool).run('What is the weather in Lyon?')
  for await (const event of run) {
    if (event.type === 'tool.result') {
      expect(event.result.kind).toBe('value')
      outputs.push(event.result.output)
    }
  }
  return { outputs, result: await run.result, received: remote.received }
}

describe('delegate a task to a remote agent', () => {
  it('given a remote agent that completes the task with text, data and file artifacts, when the model calls its tool, then the model gets the text joined by lines, the data values, the files by reference or size, and the task’s ids', async () => {
    const completed = {
      task: {
        id: 'task-1',
        contextId: 'context-1',
        status: { state: 'TASK_STATE_COMPLETED' },
        artifacts: [
          { artifactId: 'summary', parts: [{ text: 'Sunny.' }, { text: 'Light wind.' }] },
          { artifactId: 'measures', parts: [{ data: { temperature: 21, unit: 'celsius' } }] },
          {
            artifactId: 'charts',
            parts: [
              { url: 'https://weather.test/lyon.png', mediaType: 'image/png' },
              // A raw part reaches the model by its decoded size only, never its bytes.
              { raw: 'JVBERi0xLjQ=', filename: 'report.pdf', mediaType: 'application/pdf' },
            ],
          },
        ],
      },
    }
    const { outputs, result, received } = await delegate(completed)

    expect(outputs).toEqual([
      {
        text: 'Sunny.\nLight wind.',
        data: [{ temperature: 21, unit: 'celsius' }],
        files: [
          { url: 'https://weather.test/lyon.png', mediaType: 'image/png' },
          { filename: 'report.pdf', mediaType: 'application/pdf', bytes: 8 },
        ],
        taskId: 'task-1',
        contextId: 'context-1',
      },
    ])
    expect(JSON.stringify(outputs)).not.toContain('JVBERi0xLjQ=')
    expect(result.stopReason).toBe('end')
    expect(result.output).toBe('Sunny in Lyon.')

    // One blocking SendMessage, at A2A 1.0, for the card's tenant, with the model's text.
    expect(received).toHaveLength(1)
    const [sent] = received
    expect(sent).toMatchObject({ method: 'SendMessage', version: '1.0', tenant: 'team-blue' })
    expect(sent?.message).toMatchObject({ role: 'ROLE_USER', parts: [{ text: 'Lyon today?' }] })
    // The messageId is the tool call's idempotency key (runId:step:index) and the round, 0 first.
    expect(sent?.message).toMatchObject({ messageId: expect.stringMatching(/^.+:1:0:0$/) })
    expect(sent?.message).not.toHaveProperty('taskId')
  })

  it('given a completed task without artifacts, when the model calls the tool, then the value is its status message', async () => {
    const { outputs } = await delegate({
      task: {
        id: 'task-2',
        contextId: 'context-2',
        status: {
          state: 'TASK_STATE_COMPLETED',
          message: { messageId: 'm1', role: 'ROLE_AGENT', parts: [{ text: 'Sunny in Lyon.' }] },
        },
      },
    })
    expect(outputs).toEqual([{ text: 'Sunny in Lyon.', taskId: 'task-2', contextId: 'context-2' }])
  })

  it('given a remote agent that replies with a direct message, when the model calls the tool, then the value holds its parts and no task ids', async () => {
    const { outputs } = await delegate({
      message: {
        messageId: 'm2',
        role: 'ROLE_AGENT',
        parts: [{ text: 'Sunny in Lyon.' }, { data: { temperature: 21 } }],
      },
    })
    expect(outputs).toEqual([{ text: 'Sunny in Lyon.', data: [{ temperature: 21 }] }])
  })
})
