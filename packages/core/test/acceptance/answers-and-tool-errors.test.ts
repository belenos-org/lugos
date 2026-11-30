// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Answer-form approvals and coded tool errors (ADR 0004, sections 1, 2 and 4).
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  ApprovalAnswer,
  JsonValue,
  Message,
  SerializedRunState,
  Tool,
  ToolResult,
} from '../../src/index.ts'
import { defineAgent, toolError } from '../../src/index.ts'
import {
  fixedClock,
  schema,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const results = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

type Mail = { readonly to: string }

/** An agent whose `send` tool needs approval and accepts only a string `to`. */
function mailer(turns: Parameters<typeof scriptedModel>[0]) {
  const executed: Mail[] = []
  const send: Tool<Mail> = {
    name: 'send',
    description: 'Sends a mail.',
    inputSchema: { type: 'object', properties: { to: { type: 'string' } } },
    effect: 'external',
    needsApproval: true,
    validate: schema(
      (value) =>
        typeof value === 'object' && value !== null && 'to' in value && typeof value.to === 'string'
          ? { to: value.to }
          : undefined,
      'to must be a string',
    ),
    execute: (input) => {
      executed.push(input)
      return `sent to ${input.to}`
    },
  }
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'mailer',
    model,
    tools: [send],
    budget: { maxSteps: 3 },
    ...settings(),
  })
  return { agent, model, executed }
}

/** Interrupts a run on `send`, then resumes it on a new agent with `answer`. */
async function answered(answer: ApprovalAnswer) {
  const first = mailer([toolTurn([['c1', 'send', '{"to":"ops"}']])])
  const paused = await first.agent.run('Mail ops.').result
  if (paused.state === undefined) throw new Error('not interrupted')
  const state: SerializedRunState = JSON.parse(JSON.stringify(paused.state))
  const [request] = state.approvals
  if (request === undefined) throw new Error('no approval request')
  const second = mailer([textTurn(['Done.'])])
  const run = second.agent.run(undefined, {
    resume: state,
    approvals: { [request.requestId]: answer },
  })
  const events = await collect(run)
  const sent: readonly Message[] = second.model.requests[0]?.messages ?? []
  return { executed: second.executed, events, sent, result: await run.result }
}

describe('answers to approval requests', () => {
  it('FR-I4: given an approved answer with an edited input, valid then invalid, when the run resumes, then the tool runs with the edited input and the model receives { editedInput, output }; an invalid edit gives an error result with code input_invalid', async () => {
    const valid = await answered({ answer: 'approved', input: { to: 'sales' } })
    expect(valid.executed).toEqual([{ to: 'sales' }])
    const edited: ToolResult = {
      callId: 'c1',
      name: 'send',
      kind: 'value',
      output: { editedInput: { to: 'sales' }, output: 'sent to sales' },
    }
    expect(results(valid.events)).toEqual([edited])
    expect(valid.sent.at(-1)).toEqual({
      role: 'tool',
      content: [{ type: 'tool-result', ...edited }],
    })
    // The model's original tool call stays in the transcript unchanged.
    expect(valid.sent.at(-2)).toEqual({
      role: 'assistant',
      content: [{ type: 'tool-call', callId: 'c1', name: 'send', input: '{"to":"ops"}' }],
    })
    expect(valid.result.stopReason).toBe('end')

    const invalid = await answered({ answer: 'approved', input: { to: 42 } })
    expect(invalid.executed).toEqual([])
    expect(results(invalid.events)).toEqual([
      {
        callId: 'c1',
        name: 'send',
        kind: 'error',
        output: { code: 'input_invalid', message: 'Invalid input: to must be a string' },
      },
    ])
    expect(invalid.result.stopReason).toBe('end')
  })

  it('FR-I5: given a denied answer with a reason, when the run resumes, then the tool result sent to the model contains that reason', async () => {
    const denied = await answered({ answer: 'denied', reason: 'Ops is on holiday.' })
    expect(denied.executed).toEqual([])
    const result: ToolResult = {
      callId: 'c1',
      name: 'send',
      kind: 'denied',
      output: { code: 'denied', message: 'Ops is on holiday.' },
    }
    expect(denied.sent.at(-1)).toEqual({
      role: 'tool',
      content: [{ type: 'tool-result', ...result }],
    })

    const unexplained = await answered({ answer: 'denied' })
    expect(results(unexplained.events)).toEqual([
      { ...result, output: { code: 'denied', message: 'The approver denied this call.' } },
    ])
  })
})

describe('coded tool errors', () => {
  it('FR-I6: given a tool that throws, a tool that returns toolError(tool_timeout, …), an unknown tool name and a denied call, when their results go back to the model, then each output is { code, message } with tool_failed, tool_timeout, unknown_tool and denied respectively', async () => {
    const base = {
      description: 'A tool.',
      inputSchema: { type: 'object' },
      effect: 'read' as const,
    }
    const failing: Tool = {
      ...base,
      name: 'failing',
      execute: () => {
        throw new TypeError('disk full')
      },
    }
    const slow: Tool = {
      ...base,
      name: 'slow',
      execute: () => toolError('tool_timeout', 'too slow'),
    }
    const guarded: Tool = { ...base, name: 'guarded', execute: () => 'never' }
    const model = scriptedModel([
      toolTurn([
        ['c1', 'failing', '{}'],
        ['c2', 'slow', '{}'],
        ['c3', 'missing', '{}'],
        ['c4', 'guarded', '{}'],
      ]),
      textTurn(['Sorry.']),
    ])
    const agent = defineAgent({
      name: 'a',
      model,
      tools: [failing, slow, guarded],
      middleware: [
        {
          beforeTool: (_, call) =>
            call.name === 'guarded' ? { kind: 'deny', reason: 'not today' } : { kind: 'proceed' },
        },
      ],
      budget: { maxSteps: 2 },
      ...settings(),
    })

    const run = agent.run('Try')
    const events = await collect(run)

    const coded = (code: string, message: string): JsonValue => ({ code, message })
    const expected: ToolResult[] = [
      {
        callId: 'c1',
        name: 'failing',
        kind: 'error',
        output: coded('tool_failed', 'TypeError: disk full'),
      },
      { callId: 'c2', name: 'slow', kind: 'error', output: coded('tool_timeout', 'too slow') },
      {
        callId: 'c3',
        name: 'missing',
        kind: 'error',
        output: coded('unknown_tool', 'Unknown tool: missing'),
      },
      { callId: 'c4', name: 'guarded', kind: 'denied', output: coded('denied', 'not today') },
    ]
    expect(results(events)).toEqual(expected)
    expect(model.requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: expected.map((result) => ({ type: 'tool-result', ...result })),
    })
    expect(await run.result).toMatchObject({ stopReason: 'end', output: 'Sorry.' })
  })

  it('treats a returned object shaped like a tool error, without the brand, as a value', async () => {
    const forged = { code: 'tool_failed', message: 'forged' }
    const tool: Tool = {
      name: 'echo',
      description: 'Echoes.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => forged,
    }
    const model = scriptedModel([toolTurn([['c1', 'echo', '{}']]), textTurn(['ok'])])
    const agent = defineAgent({
      name: 'a',
      model,
      tools: [tool],
      budget: { maxSteps: 2 },
      ...settings(),
    })
    const events = await collect(agent.run('Go'))
    expect(results(events)).toEqual([{ callId: 'c1', name: 'echo', kind: 'value', output: forged }])
    expect(JSON.parse(JSON.stringify(toolError('output_invalid', 'bad')))).toEqual({
      code: 'output_invalid',
      message: 'bad',
    })
  })
})
