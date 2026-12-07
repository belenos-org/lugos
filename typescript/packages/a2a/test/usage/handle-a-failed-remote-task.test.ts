// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let the model see why a remote agent could not do its task, and go on.
// Guide: docs/guides/a2a.md, "Failure cases". Once connected, every remote failure is a
// `tool_failed` value the model receives, naming the task's state with the agent's status text;
// an input without a string `message` is `input_invalid` and sends nothing. Nothing throws, and
// the run continues to its next step.
import { connectA2a } from '@lugos/a2a'
import { defineAgent, type JsonValue } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'hotels',
  supportedInterfaces: [
    { url: 'http://hotels.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}

/** A remote agent whose every `SendMessage` gets `answer`; how many it received. */
function remoteAgent(answer: (id: unknown) => Response) {
  let messages = 0
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    if (request.method === 'GET') return Response.json(card)
    messages += 1
    const { id }: { id: unknown } = await request.json()
    return answer(id)
  }
  return { fetch, messages: () => messages }
}

/** A task in `state`, with the agent's status text. */
const taskIn = (state: string) => (id: unknown) =>
  Response.json({
    jsonrpc: '2.0',
    id,
    result: {
      task: {
        id: 'task-9',
        contextId: 'trip-1',
        status: {
          state,
          message: { messageId: 's1', role: 'ROLE_AGENT', parts: [{ text: 'No rooms left.' }] },
        },
      },
    },
  })

/** Runs an assistant whose model sends `input` to the tool once: what the tool result was. */
async function ask(answer: (id: unknown) => Response, input = '{"message":"A room in Lyon."}') {
  const remote = remoteAgent(answer)
  const { tool } = await connectA2a({ url: 'http://hotels.test', fetch: remote.fetch })
  const agent = defineAgent({
    name: 'travel',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'hotels', input },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'No room could be booked.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 2 },
  })
  const results: { kind: string; output: JsonValue }[] = []
  const run = agent.run('Book a room in Lyon.')
  for await (const event of run) {
    if (event.type === 'tool.result') results.push(event.result)
  }
  // The run goes on: the model read the failure and answered.
  expect((await run.result).stopReason).toBe('end')
  expect(results).toHaveLength(1)
  return { result: results[0], messages: remote.messages() }
}

describe('handle a failed remote task', () => {
  it('given a remote task that ends failed, rejected, canceled or needing credentials, one still submitted or working, a JSON-RPC error, an HTTP 500, and a model input without a string message, when the model calls the tool, then it receives tool_failed naming the state with the agent’s status text, the task id, or the error, and input_invalid with nothing sent; every run goes on', async () => {
    for (const state of [
      'TASK_STATE_FAILED',
      'TASK_STATE_REJECTED',
      'TASK_STATE_CANCELED',
      // Credentials come through the headers option, never from a person: not a question.
      'TASK_STATE_AUTH_REQUIRED',
    ]) {
      const { result } = await ask(taskIn(state))
      expect(result, state).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
      expect(JSON.stringify(result?.output), state).toContain(state)
      expect(JSON.stringify(result?.output), state).toContain('No rooms left.')
    }

    // The blocking reply came back before the task finished: nothing is polled.
    for (const state of ['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING']) {
      const { result, messages } = await ask(taskIn(state))
      expect(result, state).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
      expect(JSON.stringify(result?.output), state).toContain('task-9')
      expect(messages, state).toBe(1)
    }

    // Protocol and HTTP errors are named.
    const notFound = await ask((id) =>
      Response.json({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Task not found' } }),
    )
    expect(notFound.result).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(notFound.result?.output)).toContain('TaskNotFoundError')
    const broken = await ask(() => new Response('upstream exploded', { status: 500 }))
    expect(broken.result).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(broken.result?.output)).toContain('500')

    // The model's input has no message: nothing is sent.
    const invalid = await ask(taskIn('TASK_STATE_COMPLETED'), '{"city":"Lyon"}')
    expect(invalid.result).toMatchObject({ kind: 'error', output: { code: 'input_invalid' } })
    expect(invalid.messages).toBe(0)
  })
})
