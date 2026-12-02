// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A tool call is one blocking `SendMessage` (ADR 0011, section 8): FR-A2A3 to FR-A2A5, against
// the in-process server and hand-written wire fixtures.
import type { JsonValue, ModelStreamPart, Tool, ToolContext, ToolResultPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { connectA2a } from '../../src/index.ts'
import { COMPLETE_DATA, COMPLETE_TEXT, STATUS_TEXT, tckExecutor } from '../support/executor.ts'
import { SEND_MESSAGE, type TestFetch, testFetch } from '../support/fetch.ts'
import { callTurn, scriptedAgent, textTurn, toolResultsIn } from '../support/runs.ts'
import {
  AGENT_URL,
  a2aServer,
  agentCard,
  CARD_URL,
  type Handler,
  isRecord,
  RPC_URL,
} from '../support/server.ts'
import { wireFixture } from '../support/wire.ts'

const HEADERS = { Authorization: 'Bearer test-token' }

/** A tool that records the idempotency key of each of its calls before running `tool`. */
function keyed(tool: Tool): { readonly tool: Tool; readonly keys: string[] } {
  const keys: string[] = []
  return {
    keys,
    tool: {
      ...tool,
      execute: (input: unknown, ctx: ToolContext) => {
        keys.push(ctx.idempotencyKey)
        return tool.execute(input, ctx)
      },
    },
  }
}

/** Connects to `handler` with the test headers. */
async function connect(handler: Handler): Promise<{ wire: TestFetch; tool: Tool }> {
  const wire = testFetch(handler)
  const { tool } = await connectA2a({
    url: AGENT_URL,
    fetch: wire.fetch,
    headers: () => HEADERS,
    name: 'weather',
  })
  return { wire, tool }
}

/** One run whose model calls `tool` with `turn`, then ends; what the model received. */
async function runOnce(tool: Tool, turn: readonly ModelStreamPart[]) {
  const { agent, model } = scriptedAgent([tool], [turn, textTurn('Done.')])
  const result = await agent.run('Ask the remote agent.').result
  return { result, results: toolResultsIn(model.requests[1]), requests: model.requests }
}

const value = (output: JsonValue): readonly ToolResultPart[] => [
  { type: 'tool-result', callId: 'call-1', name: 'weather', kind: 'value', output },
]

/** The one tool result, which must be a `tool_failed` error; its message. */
function failure(results: readonly ToolResultPart[]): string {
  expect(results).toHaveLength(1)
  const [result] = results
  expect(result).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
  const output = result?.output
  return isRecord(output) && typeof output.message === 'string' ? output.message : ''
}

/** Hand-written wire fixture: `reply` as the result of the first `SendMessage`. */
const replying = (reply: Record<string, unknown>): Handler =>
  wireFixture(AGENT_URL, agentCard(), [{ jsonrpc: '2.0', id: 0, ...reply }])

const context = (signal: AbortSignal): ToolContext => ({
  context: undefined,
  signal,
  step: 1,
  callId: 'call-1',
  idempotencyKey: 'run-1:1:0',
})

describe('a tool call', () => {
  it('FR-A2A3: given the connected tool and a script calling it with { message: tck-complete-task weather }, on a server whose executor completes the task with a text artifact and a data artifact, when the run executes it, then the run ends end; the model’s next request holds the value { text, data, taskId, contextId } with the artifact’s text, the data part’s value and the task’s ids as the server recorded them; the one SendMessage request is a POST to the interface URL with method SendMessage, A2A-Version: 1.0, the headers values, and a message with role ROLE_USER, one part { text: tck-complete-task weather }, messageId <idempotencyKey>:0, no taskId or contextId, and configuration.returnImmediately absent or false', async () => {
    const server = tckExecutor()
    const { wire, tool } = await connect(
      a2aServer({ card: agentCard(), executor: server.executor }),
    )
    const recording = keyed(tool)
    const { result, results } = await runOnce(
      recording.tool,
      callTurn('weather', 'tck-complete-task weather'),
    )

    expect(result.stopReason).toBe('end')
    const [seen] = server.seen
    expect(server.seen).toHaveLength(1)
    expect(results).toEqual(
      value({
        text: COMPLETE_TEXT,
        data: [COMPLETE_DATA],
        taskId: seen?.taskId ?? 'unseen',
        contextId: seen?.contextId ?? 'unseen',
      }),
    )
    const sent = wire.requests.filter(({ method }) => method === 'POST')
    expect(sent).toHaveLength(1)
    const [send] = sent
    expect(send?.url.href).toBe(RPC_URL)
    expect(send?.rpcMethod).toBe(SEND_MESSAGE)
    expect(send?.headers.get('A2A-Version')).toBe('1.0')
    expect(send?.headers.get('Authorization')).toBe(HEADERS.Authorization)
    const [key] = recording.keys
    expect(send?.params.message).toEqual({
      role: 'ROLE_USER',
      parts: [{ text: 'tck-complete-task weather' }],
      messageId: `${key}:0`,
    })
    expect(seen?.messageId).toBe(`${key}:0`)
    const configuration = send?.params.configuration
    const returnImmediately = isRecord(configuration) ? configuration.returnImmediately : undefined
    expect([undefined, false]).toContain(returnImmediately)
  })

  it('FR-A2A4: given scripts calling the tool with: tck-message-response (a direct message with a text and a data part); tck-reject-task, tck-fail-task, an executor that throws, tck-cancel-task and tck-auth-required, each with a status message; a hand-written server answering a blocking SendMessage with a task in TASK_STATE_WORKING; a server answering a JSON-RPC error; a 500 with a text body; inputs { message: 3 } and {}, when the runs execute them, then the direct message is a value { text, data } with no taskId; each failing state, the thrown executor (a FAILED task) and AUTH_REQUIRED give a tool_failed error naming the state and holding the status text; WORKING gives a tool_failed error holding the taskId, and no other request follows; the JSON-RPC error gives a tool_failed error naming the error; the 500 gives a tool_failed error; the invalid inputs give input_invalid errors and send no request; every run continues to its next step; nothing throws', async () => {
    const server = tckExecutor()
    const { wire, tool } = await connect(
      a2aServer({ card: agentCard(), executor: server.executor }),
    )
    const ran = async (message: JsonValue) => {
      const { result, results, requests } = await runOnce(tool, callTurn('weather', message))
      expect(result.stopReason, JSON.stringify(message)).toBe('end')
      expect(requests).toHaveLength(2)
      return results
    }

    expect(await ran('tck-message-response')).toEqual(
      value({ text: COMPLETE_TEXT, data: [COMPLETE_DATA] }),
    )
    const failing = [
      ['tck-reject-task', 'TASK_STATE_REJECTED'],
      ['tck-fail-task', 'TASK_STATE_FAILED'],
      ['tck-cancel-task', 'TASK_STATE_CANCELED'],
      ['tck-auth-required', 'TASK_STATE_AUTH_REQUIRED'],
    ] as const
    for (const [behaviour, state] of failing) {
      const message = failure(await ran(`${behaviour} weather`))
      expect(message).toContain(state)
      expect(message).toContain(STATUS_TEXT[behaviour])
    }
    expect(failure(await ran('tck-throw'))).toContain('TASK_STATE_FAILED')

    const before = wire.requests.length
    expect(await ran(3)).toMatchObject([{ kind: 'error', output: { code: 'input_invalid' } }])
    const empty: readonly ModelStreamPart[] = [
      { type: 'tool-call', callId: 'call-1', name: 'weather', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const { result, results } = await runOnce(tool, empty)
    expect(result.stopReason).toBe('end')
    expect(results).toMatchObject([{ kind: 'error', output: { code: 'input_invalid' } }])
    expect(wire.requests.length).toBe(before)

    // Hand-written wire fixtures: what the SDK server will not answer.
    const working = await connect(
      replying({
        result: {
          task: { id: 'task-w', contextId: 'ctx-w', status: { state: 'TASK_STATE_WORKING' } },
        },
      }),
    )
    const stuck = await runOnce(working.tool, callTurn('weather', 'tck-wait'))
    expect(stuck.result.stopReason).toBe('end')
    expect(failure(stuck.results)).toContain('task-w')
    expect(working.wire.requests.map(({ method, url }) => `${method} ${url.href}`)).toEqual([
      `GET ${CARD_URL}`,
      `POST ${RPC_URL}`,
    ])

    const errored = await connect(
      replying({ error: { code: -32001, message: 'Task not found: task-0' } }),
    )
    const notFound = await runOnce(errored.tool, callTurn('weather', 'tck-complete-task'))
    expect(notFound.result.stopReason).toBe('end')
    expect(failure(notFound.results)).toContain('TaskNotFoundError')

    const broken = await connect(async (request) =>
      request.method === 'GET'
        ? Response.json(agentCard())
        : new Response('upstream exploded', { status: 500 }),
    )
    const crashed = await runOnce(broken.tool, callTurn('weather', 'tck-complete-task'))
    expect(crashed.result.stopReason).toBe('end')
    expect(failure(crashed.results)).toContain('500')
  })

  it('FR-A2A5: given a tool call in flight on tck-wait (the executor waits; the test fetch honours the Request’s signal) when the run’s signal aborts; the same during a resumed round, the taskId known; connection.tool.execute called directly with valid input and a ctx.signal already aborted, when the runs are aborted; execute runs, then the SendMessage request’s signal is aborted and the run ends aborted; no CancelTask or other request follows in either case; the direct execute rejects with exactly the signal’s reason and sends no SendMessage', async () => {
    const server = tckExecutor()
    const { wire, tool } = await connect(
      a2aServer({ card: agentCard(), executor: server.executor }),
    )
    const { agent } = scriptedAgent([tool], [callTurn('weather', 'tck-wait'), textTurn('Done.')])
    const controller = new AbortController()
    const waiting = server.waiting()
    const inFlight = agent.run('Ask the remote agent.', { signal: controller.signal })
    await Promise.race([waiting, inFlight.result])
    controller.abort(new Error('the caller stops'))
    expect((await inFlight.result).stopReason).toBe('aborted')
    expect(wire.requests.map(({ method }) => method)).toEqual(['GET', 'POST'])
    expect(wire.requests[1]?.request.signal.aborted).toBe(true)

    // A resumed round: the follow-up hangs until the run's signal aborts it.
    const resumedServer = tckExecutor()
    const inner = a2aServer({ card: agentCard(), executor: resumedServer.executor })
    let posts = 0
    let arrived = () => {}
    const hung = new Promise<void>((resolve) => {
      arrived = resolve
    })
    const hanging: Handler = (request) => {
      if (request.method !== 'POST' || ++posts === 1) return inner(request)
      arrived()
      return new Promise<Response>(() => {})
    }
    const resumed = await connect(hanging)
    const asking = scriptedAgent(
      [resumed.tool],
      [callTurn('weather', 'tck-input-required weather'), textTurn('Done.')],
    )
    const asked = await asking.agent.run('Ask the remote agent.').result
    expect(asked.stopReason).toBe('interrupted')
    const state = asked.state ?? expect.fail('no state')
    const stop = new AbortController()
    const approvals = Object.fromEntries(
      state.approvals.map(({ requestId }) => [
        requestId,
        { answer: 'approved' as const, content: { reply: 'Paris' } },
      ]),
    )
    const again = asking.agent.run(undefined, { resume: state, approvals, signal: stop.signal })
    await Promise.race([hung, again.result])
    stop.abort(new Error('the caller stops again'))
    expect((await again.result).stopReason).toBe('aborted')
    const posted = resumed.wire.requests.filter(({ method }) => method === 'POST')
    expect(posted.map(({ rpcMethod }) => rpcMethod)).toEqual([SEND_MESSAGE, SEND_MESSAGE])
    expect(posted[1]?.params.message).toMatchObject({ taskId: resumedServer.seen[0]?.taskId })
    expect(posted[1]?.request.signal.aborted).toBe(true)
    expect(resumed.wire.refused).toEqual([])
    expect(wire.refused).toEqual([])

    const direct = new AbortController()
    const reason = new Error('already stopped')
    direct.abort(reason)
    const before = wire.requests.length
    await expect(
      tool.execute({ message: 'tck-complete-task' }, context(direct.signal)),
    ).rejects.toBe(reason)
    expect(wire.requests.length).toBe(before)
  })

  it('rejects with exactly the signal’s reason when execute, called directly, is aborted in flight (M7 judge, F2)', async () => {
    const server = tckExecutor()
    const { wire, tool } = await connect(
      a2aServer({ card: agentCard(), executor: server.executor }),
    )
    const controller = new AbortController()
    const reason = new Error('stopped in flight')
    const waiting = server.waiting()
    const result = tool.execute({ message: 'tck-wait' }, context(controller.signal))
    await waiting
    controller.abort(reason)
    // A failure value here would let a durable journal record a failed tool call, not an abort.
    await expect(result).rejects.toBe(reason)
    expect(wire.requests.filter(({ method }) => method === 'POST')).toHaveLength(1)
  })
})
