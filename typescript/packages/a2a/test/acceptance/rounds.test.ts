// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `INPUT_REQUIRED` is a returned ask (ADR 0011, section 9): FR-A2A6 to FR-A2A8, against the
// in-process server, each resume going through JSON as a restarted process reads its state.
import type { JsonValue, SerializedRunState, Tool, ToolContext, ToolResultPart } from '@lugos/core'
import { parseElicitation } from '@lugos/hitl'
import { describe, expect, it } from 'vitest'
import { connectA2a } from '../../src/index.ts'
import { type ExecutorOptions, QUESTIONS, tckExecutor } from '../support/executor.ts'
import { SEND_MESSAGE, testFetch } from '../support/fetch.ts'
import {
  callTurn,
  resumeApproved,
  scriptedAgent,
  textTurn,
  throughJson,
  toolResultsIn,
} from '../support/runs.ts'
import { AGENT_URL, a2aServer, agentCard, isRecord } from '../support/server.ts'

/** ADR 0011, section 9's form. */
const FORM = {
  type: 'object',
  properties: { reply: { type: 'string', title: 'Reply' } },
  required: ['reply'],
}

/** A tool that records the idempotency key of each of its calls before running `tool`. */
function keyed(tool: Tool, keys: string[]): Tool {
  return {
    ...tool,
    execute: (input: unknown, ctx: ToolContext) => {
      keys.push(ctx.idempotencyKey)
      return tool.execute(input, ctx)
    },
  }
}

/** A server, its test `fetch`, and a fresh connection to it for each process. */
function remote(options: ExecutorOptions = {}) {
  const server = tckExecutor(options)
  const wire = testFetch(a2aServer({ card: agentCard(), executor: server.executor }))
  const keys: string[] = []
  const connect = async (extra: { readonly maxRounds?: number } = {}) => {
    const { tool } = await connectA2a({
      url: AGENT_URL,
      fetch: wire.fetch,
      name: 'weather',
      ...extra,
    })
    return keyed(tool, keys)
  }
  const messages = () =>
    wire.requests
      .filter(({ rpcMethod }) => rpcMethod === SEND_MESSAGE)
      .map(({ params }) => params.message)
  return { server, wire, keys, connect, messages }
}

/** A first run whose model calls the tool with `message`; it must interrupt. */
async function interrupted(tool: Tool, message: string) {
  const { agent, model } = scriptedAgent([tool], [callTurn('weather', message), textTurn('Done.')])
  const result = await agent.run('Ask the remote agent.').result
  expect(result.stopReason).toBe('interrupted')
  const state = result.state ?? expect.fail('the run did not interrupt')
  return { agent, model, state }
}

/** `state` with its one request's `carry` replaced. */
const withCarry = (state: SerializedRunState, carry: JsonValue): SerializedRunState => ({
  ...state,
  approvals: state.approvals.map((request) => ({ ...request, carry })),
})

/** Resumes `state` in a new process (a new agent over `tool`) whose model then ends the run. */
async function resumedIn(tool: Tool, state: SerializedRunState, content: JsonValue) {
  const { agent, model } = scriptedAgent([tool], [textTurn('Done.')])
  const result = await resumeApproved(agent, state, content)
  return { result, results: toolResultsIn(model.requests[0]) }
}

const errorOf = (results: readonly ToolResultPart[]) => {
  expect(results).toHaveLength(1)
  return results[0]?.kind === 'error' ? results[0].output : { kind: results[0]?.kind }
}

describe('INPUT_REQUIRED rounds', () => {
  it('FR-A2A6: given the server’s executor answering tck-input-required with TASK_STATE_INPUT_REQUIRED and the status message Which city?, and another answering it with a status message holding only a data part, when a run calls the tool, then the run ends interrupted with one request holding elicitation { message: Which city?, requestedSchema } with ADR 0011, section 9’s form, and carry { taskId, contextId, round: 1 } with the server’s ids; the form passes @lugos/hitl’s parseElicitation; no tool result reached the model; the second gives the message The remote agent weather needs more input.', async () => {
    const asking = remote()
    const { model, state } = await interrupted(await asking.connect(), 'tck-input-required weather')
    const [seen] = asking.server.seen
    expect(state.approvals).toHaveLength(1)
    const [request] = state.approvals
    expect(request?.elicitation).toEqual({ message: 'Which city?', requestedSchema: FORM })
    expect(request?.carry).toEqual({
      taskId: seen?.taskId ?? 'unseen',
      contextId: seen?.contextId ?? 'unseen',
      round: 1,
    })
    expect(parseElicitation(request?.elicitation)).toEqual({ value: request?.elicitation })
    expect(model.requests).toHaveLength(1)
    expect(toolResultsIn(model.requests[0])).toEqual([])

    const dataOnly = remote({ question: [{ data: { field: 'city' } }] })
    const second = await interrupted(await dataOnly.connect(), 'tck-input-required weather')
    expect(second.state.approvals[0]?.elicitation?.message).toBe(
      'The remote agent weather needs more input.',
    )
  })

  it('FR-A2A7: given the interrupt of FR-A2A6, when its state goes through JSON, a new connectA2a and a new agent are built, and the run is resumed approved with content: { reply: Paris }, then one new SendMessage is sent, with the task’s taskId and contextId, role ROLE_USER, one part { text: Paris } and messageId <idempotencyKey>:1; the executor saw it on the same task; the task completes, the model’s next request holds the value, and the run ends end', async () => {
    const asking = remote()
    const { state } = await interrupted(await asking.connect(), 'tck-input-required weather')
    const restored = throughJson(state)
    const { result, results } = await resumedIn(await asking.connect(), restored, {
      reply: 'Paris',
    })

    const [first, second] = asking.server.seen
    const [key, again] = asking.keys
    expect(again).toBe(key)
    expect(asking.messages()).toHaveLength(2)
    expect(asking.messages()[1]).toEqual({
      messageId: `${key}:1`,
      taskId: first?.taskId,
      contextId: first?.contextId,
      role: 'ROLE_USER',
      parts: [{ text: 'Paris' }],
    })
    expect(second).toMatchObject({ followUp: true, taskId: first?.taskId, text: 'Paris' })
    expect(results).toEqual([
      {
        type: 'tool-result',
        callId: 'call-1',
        name: 'weather',
        kind: 'value',
        output: {
          text: 'It is sunny in Paris.',
          taskId: first?.taskId ?? 'unseen',
          contextId: first?.contextId ?? 'unseen',
        },
      },
    ])
    expect(result.stopReason).toBe('end')
  })

  it('FR-A2A8: given tck-multi-turn (ACTS CORE-MULTI-001: two asks, then completion); the same with maxRounds: 1; the interrupt of FR-A2A6 resumed denied with a reason; the same resumed approved with contents { reply: 3 }, {}, { reply: x, other: 1 } and Paris, written to the state without the desk; the same resumed approved with { reply: Paris } after its request’s carry was replaced in the state by { taskId: 1, contextId: c, round: 1 }, { taskId: t, round: 1 } and { taskId: t, contextId: c, round: 0.5 }, when the runs resume each time they interrupt, then multi-turn completes after two resumes, with messageIds <key>:0, <key>:1 and <key>:2 on the same task and round 1 then 2 in the carries; with maxRounds: 1 the second ask ends the tool call tool_failed with no interrupt; the denial reaches the model as denied and no request is sent; each invalid content ends the tool call input_invalid and each malformed carry ends it tool_failed, and no request is sent', async () => {
    // CORE-MULTI-001: two asks, two resumes, one task.
    const multi = remote()
    const turn = await interrupted(await multi.connect(), 'tck-multi-turn weather')
    const asked: string[] = []
    const rounds: unknown[] = []
    let state: SerializedRunState | undefined = turn.state
    let last = turn.model
    for (const reply of ['Paris', 'Monday']) {
      const [request] = state?.approvals ?? []
      asked.push(request?.elicitation?.message ?? '')
      const carry = request?.carry
      rounds.push(isRecord(carry) ? carry.round : undefined)
      const next = scriptedAgent(
        [await multi.connect()],
        reply === 'Paris' ? [] : [textTurn('Done.')],
      )
      const result = await resumeApproved(next.agent, state ?? expect.fail('no state'), { reply })
      state = result.state
      last = next.model
      if (reply === 'Monday') expect(result.stopReason).toBe('end')
      else expect(result.stopReason).toBe('interrupted')
    }
    expect(asked).toEqual([...QUESTIONS])
    expect(rounds).toEqual([1, 2])
    const [key] = multi.keys
    expect(
      multi.messages().map((message) => (isRecord(message) ? message.messageId : undefined)),
    ).toEqual([`${key}:0`, `${key}:1`, `${key}:2`])
    const tasks = new Set(multi.server.seen.map(({ taskId }) => taskId))
    expect(tasks.size).toBe(1)
    expect(toolResultsIn(last.requests[0])).toMatchObject([
      { kind: 'value', output: { text: 'It is sunny in Paris on Monday.' } },
    ])

    // maxRounds: 1: the second ask is a tool_failed value, not an interrupt.
    const bounded = remote()
    const once = await interrupted(
      await bounded.connect({ maxRounds: 1 }),
      'tck-multi-turn weather',
    )
    const capped = scriptedAgent([await bounded.connect({ maxRounds: 1 })], [textTurn('Done.')])
    const ended = await resumeApproved(capped.agent, once.state, { reply: 'Paris' })
    expect(ended.stopReason).toBe('end')
    expect(errorOf(toolResultsIn(capped.model.requests[0]))).toMatchObject({ code: 'tool_failed' })

    // Denied, invalid answers and malformed carries: nothing is sent.
    const quiet = remote()
    const ask = await interrupted(await quiet.connect(), 'tck-input-required weather')
    const sent = quiet.messages().length
    const denying = scriptedAgent([await quiet.connect()], [textTurn('Done.')])
    const restored = throughJson(ask.state)
    const denials = Object.fromEntries(
      restored.approvals.map(({ requestId }) => [
        requestId,
        { answer: 'denied' as const, reason: 'Not now.' },
      ]),
    )
    const denied = await denying.agent.run(undefined, { resume: restored, approvals: denials })
      .result
    expect(denied.stopReason).toBe('end')
    expect(toolResultsIn(denying.model.requests[0])).toMatchObject([{ kind: 'denied' }])

    for (const content of [{ reply: 3 }, {}, { reply: 'x', other: 1 }, 'Paris']) {
      const { results } = await resumedIn(await quiet.connect(), ask.state, content)
      expect(errorOf(results), JSON.stringify(content)).toMatchObject({ code: 'input_invalid' })
    }
    const malformed: readonly JsonValue[] = [
      { taskId: 1, contextId: 'c', round: 1 },
      { taskId: 't', round: 1 },
      { taskId: 't', contextId: 'c', round: 0.5 },
    ]
    for (const carry of malformed) {
      const { results } = await resumedIn(await quiet.connect(), withCarry(ask.state, carry), {
        reply: 'Paris',
      })
      expect(errorOf(results), JSON.stringify(carry)).toMatchObject({ code: 'tool_failed' })
    }
    expect(quiet.messages()).toHaveLength(sent)
  })
})
