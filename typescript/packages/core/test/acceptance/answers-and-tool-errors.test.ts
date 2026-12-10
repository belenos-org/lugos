// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Answer-form approvals and coded tool errors (ADR 0004, sections 1, 2 and 4).
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  ApprovalAnswer,
  ContentPart,
  JsonValue,
  Message,
  Middleware,
  Save,
  SerializedRunState,
  Tool,
  ToolResult,
} from '../../src/index.ts'
import { defineAgent, toolContent, toolError } from '../../src/index.ts'
import { PNG_DATA, png } from '../support/media.ts'
import { savePort } from '../support/save-port.ts'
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
})

// Tool content (M20, ADR 0025 §4): inline parts and a JSON value, a result of kind content.
/** A tool that returns `value` whatever its input. */
function returning(name: string, value: unknown, effect: Tool['effect'] = 'read'): Tool {
  return {
    name,
    description: `Returns ${name}.`,
    inputSchema: { type: 'object' },
    effect,
    execute: () => value,
  }
}

describe('tool content', () => {
  it('FR-MED9: given a tool returning toolContent([png], {ok: true}), one returning a part with a url, one with a faulty part, and the end tool returning tool content, when a durable run calls them, then the first result is kind content with output and content, seen by afterTool and journaled as outcome attached, and the url part, the faulty part and the end tool each give tool_failed naming the rule', async () => {
    const link: ContentPart = {
      type: 'image',
      mediaType: 'image/png',
      url: 'https://example.test/a.png',
    }
    const svg = { type: 'image', mediaType: 'image/svg+xml', data: PNG_DATA }
    const tools = [
      returning(
        'snap',
        toolContent([{ type: 'text', text: 'The chart:' }, png], { ok: true }),
        'external',
      ),
      returning('link', toolContent([link])),
      // @ts-expect-error: image/svg+xml is not an image media type
      returning('bad', toolContent([svg])),
    ]
    const seen: ToolResult[] = []
    const watch: Middleware = {
      afterTool: (_ctx, _call, result) => {
        seen.push(result)
        return { kind: 'proceed' }
      },
    }
    const model = scriptedModel([
      toolTurn([
        ['c1', 'snap', '{}'],
        ['c2', 'link', '{}'],
        ['c3', 'bad', '{}'],
      ]),
      textTurn(['done']),
    ])
    const durable = savePort()
    const agent = defineAgent({
      name: 'a',
      model,
      tools,
      middleware: [watch],
      budget: { maxSteps: 2 },
      ...settings(),
    })
    const events = await durable.collect(agent.run('Show me', { durable }))
    const [snap, url, bad] = results(events)

    const attached: ToolResult = {
      callId: 'c1',
      name: 'snap',
      kind: 'content',
      output: { ok: true },
      content: [{ type: 'text', text: 'The chart:' }, png],
    }
    expect(snap).toEqual(attached)
    expect(seen.find((result) => result.name === 'snap')).toEqual(attached)
    const settles = durable.saves.flatMap(({ save }: { save: Save }) =>
      save.point === 'settle' ? [save.entry] : [],
    )
    expect(settles).toEqual([
      {
        key: 'id-1:1:0',
        outcome: { type: 'attached', value: { ok: true }, content: attached.content },
      },
    ])
    expect(url).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(url?.output)).toContain('tool content is inline only: part 0 holds a url')
    expect(bad).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(bad?.output)).toContain(
      "part 0: an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not image/svg+xml",
    )
    expect(model.requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        { type: 'tool-result', ...attached },
        { type: 'tool-result', ...url },
        { type: 'tool-result', ...bad },
      ],
    })
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })

    // The end tool's value is the run's JSON output: tool content cannot be one.
    const ending = scriptedModel([toolTurn([['c1', 'answer', '{}']])])
    const answering = defineAgent({
      name: 'a',
      model: ending,
      tools: [returning('answer', toolContent([png], 'shot'))],
      endOn: 'answer',
      budget: { maxSteps: 1 },
      ...settings(),
    })
    const ended = await collect(answering.run('Answer'))
    expect(results(ended)).toEqual([
      {
        callId: 'c1',
        name: 'answer',
        kind: 'error',
        output: {
          code: 'tool_failed',
          message: 'the end tool cannot return tool content: the run output is JSON',
        },
      },
    ])
    expect(ended.at(-1)).toEqual({ type: 'run.finished', stopReason: 'max_steps' })
  })
})
