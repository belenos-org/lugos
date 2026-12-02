// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { HookName } from '../../src/domain/decision.ts'
import type { JsonValue } from '../../src/domain/json.ts'
import { requestByteLength } from '../../src/domain/model-call.ts'
import type { RunState } from '../../src/domain/run-state.ts'
import { initialRunState, restoreRunState } from '../../src/domain/run-state.ts'
import type { Command, Consult, LoopInput, Transition } from '../../src/domain/transition.ts'
import { transition as decide } from '../../src/domain/transition.ts'

/**
 * `transition` as a run without a store sees it: each save is answered at once, as the shell
 * does, and leaves the command list. The save points are tested through the save port.
 */
function transition(state: RunState, input: LoopInput): Transition {
  let next = decide(state, input)
  const commands: Command[] = []
  for (;;) {
    commands.push(...next.commands.filter((command) => command.type !== 'save'))
    if (next.commands.at(-1)?.type !== 'save') return { state: next.state, commands }
    next = decide(next.state, { type: 'saved' })
  }
}

const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }] }
const look = { name: 'look', description: 'Looks.', inputSchema: { type: 'object' } }
const request = {
  messages: [user],
  tools: [look],
  toolChoice: 'auto' as const,
  responseFormat: { type: 'text' as const },
}
const started = (maxSteps = 1, hooks: readonly HookName[] = []) =>
  transition(initialRunState('a', [user], { budget: { maxSteps }, tools: [look], hooks }), {
    type: 'start',
    runId: 'r',
    at: 7,
    model: 'm',
  })
const kinds = (commands: readonly Command[]) =>
  commands.map((command) => (command.type === 'emit' ? command.event.type : command.type))
const consultOf = (commands: readonly Command[]): Consult => {
  const consult = commands.find((command) => command.type === 'consult')
  if (consult?.type !== 'consult') throw new Error('no consult command')
  return consult
}

function feed(state: RunState, inputs: readonly LoopInput[]) {
  const commands = []
  for (const input of inputs) {
    const next = transition(state, input)
    state = next.state
    commands.push(...next.commands)
  }
  return { state, commands }
}

describe('transition', () => {
  it('starts a run: run.started, step 1, then a text model call', () => {
    const { state, commands } = started()
    expect(state).toMatchObject({ status: 'model', runId: 'r', startedAt: 7, step: 1 })
    expect(commands).toEqual([
      { type: 'emit', event: { type: 'run.started', runId: 'r', agent: 'a', model: 'm' } },
      { type: 'emit', event: { type: 'step.started', step: 1 } },
      {
        type: 'call-model',
        request: {
          messages: [user],
          tools: [look],
          toolChoice: 'auto',
          responseFormat: { type: 'text' },
        },
      },
    ])
  })

  it('emits text deltas, then usage and run.finished when the model call ends', () => {
    const { state, commands } = feed(started().state, [
      { type: 'model-part', messageId: 'm', part: { type: 'text-delta', delta: 'He' } },
      { type: 'model-part', messageId: 'm', part: { type: 'text-delta', delta: 'llo' } },
      {
        type: 'model-part',
        messageId: 'm',
        part: {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 4, outputTokens: 2 },
        },
      },
      { type: 'model-ended' },
    ])
    expect(commands.map((command) => command.type === 'emit' && command.event)).toEqual([
      { type: 'text.delta', messageId: 'm', delta: 'He' },
      { type: 'text.delta', messageId: 'm', delta: 'llo' },
      { type: 'usage', usage: { inputTokens: 4, outputTokens: 2 } },
      { type: 'run.finished', stopReason: 'end', output: 'Hello' },
    ])
    expect(state.status).toBe('finished')
    expect(state.usage).toEqual({ inputTokens: 4, outputTokens: 2 })
    expect(state.messages.at(-1)).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello' }],
    })
  })

  it('keeps tool calls in the assistant message and charges unreported usage at its worst case', () => {
    const { state, commands } = feed(started(2).state, [
      {
        type: 'model-part',
        messageId: 'm',
        part: { type: 'tool-call', callId: 'c', name: 'look', input: '{}' },
      },
      {
        type: 'model-part',
        messageId: 'm',
        part: { type: 'finish', finishReason: { unified: 'tool-calls' } },
      },
      { type: 'model-ended' },
    ])
    expect(state.messages.at(-1)).toEqual({
      role: 'assistant',
      content: [{ type: 'tool-call', callId: 'c', name: 'look', input: '{}' }],
    })
    expect(commands[0]).toEqual({
      type: 'emit',
      event: {
        type: 'usage',
        usage: { inputTokens: requestByteLength(request), outputTokens: 0, estimated: true },
      },
    })
  })

  it('charges a model call that fails after it was sent, then ends with run.error and ignores later inputs', () => {
    const worstCase = { inputTokens: requestByteLength(request), outputTokens: 0, estimated: true }
    const fromPart = feed(started().state, [
      { type: 'model-part', messageId: 'm', part: { type: 'error', error: new TypeError('bad') } },
    ])
    expect(fromPart.commands).toEqual([
      { type: 'emit', event: { type: 'usage', usage: worstCase } },
      { type: 'emit', event: { type: 'run.error', error: { name: 'TypeError', message: 'bad' } } },
    ])
    expect(fromPart.state.usage).toEqual(worstCase)
    const error = { name: 'ProviderError', message: 'down', code: '503' }
    const failed = feed(started().state, [{ type: 'failed', error }, { type: 'model-ended' }])
    expect(failed.commands).toEqual([
      { type: 'emit', event: { type: 'usage', usage: worstCase } },
      { type: 'emit', event: { type: 'run.error', error } },
    ])
    expect(failed.state.status).toBe('finished')

    // Usage reported before the failure is charged as reported.
    const reported = feed(started().state, [
      {
        type: 'model-part',
        messageId: 'm',
        part: {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 4, outputTokens: 2 },
        },
      },
      { type: 'failed', error },
    ])
    expect(kinds(reported.commands)).toEqual(['usage', 'run.error'])
    expect(reported.state.usage).toEqual({ inputTokens: 4, outputTokens: 2 })
  })

  it('charges nothing for a model call whose request was never sent', () => {
    const part = { type: 'error' as const, error: new Error('no key'), requestSent: false }
    const fromPart = feed(started().state, [{ type: 'model-part', messageId: 'm', part }])
    expect(kinds(fromPart.commands)).toEqual(['run.error'])
    expect(fromPart.state.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    const error = { name: 'Error', message: 'no key' }
    const failed = feed(started().state, [{ type: 'failed', error, requestSent: false }])
    expect(kinds(failed.commands)).toEqual(['run.error'])
    const sent = feed(started().state, [{ type: 'failed', error, requestSent: true }])
    expect(kinds(sent.commands)).toEqual(['usage', 'run.error'])
  })

  it('charges nothing more when the run fails outside a model call', () => {
    const error = { name: 'Error', message: 'hook failed' }
    const before = transition(started(1, ['beforeModel']).state, { type: 'failed', error })
    expect(kinds(before.commands)).toEqual(['run.error'])
    expect(before.state.usage).toEqual({ inputTokens: 0, outputTokens: 0 })

    // A structured answer whose validator throws: the model call was charged once, when it ended.
    const json = initialRunState('a', [user], {
      budget: { maxSteps: 1 },
      tools: [],
      format: { type: 'json', schema: { type: 'object' } },
    })
    const checked = feed(json, [
      { type: 'start', runId: 'r', at: 7, model: 'm' },
      { type: 'model-part', messageId: 'm', part: { type: 'text-delta', delta: '{}' } },
      { type: 'model-part', messageId: 'm', part: { type: 'finish', finishReason: stop } },
      { type: 'model-ended' },
      { type: 'failed', error },
    ])
    expect(kinds(checked.commands)).toEqual([
      'run.started',
      'step.started',
      'call-model',
      'text.delta',
      'usage',
      'check-output',
      'run.error',
    ])
  })

  it('settles unknown names and invalid JSON at once and sends the rest to the shell as run-tools', () => {
    const { state, commands } = feed(started(2).state, [
      ...toolCalls(['c1', 'look', '{"at":1}'], ['c2', 'jump', '{}'], ['c3', 'look', '{']),
      { type: 'model-ended' },
    ])
    const emitted = commands.flatMap((command) =>
      command.type === 'emit' ? [command.event.type] : [command.type],
    )
    expect(emitted).toEqual(['usage', 'tool.call', 'tool.call', 'tool.call', 'run-tools'])
    expect(commands.at(-1)).toEqual({
      type: 'run-tools',
      step: 1,
      calls: [{ index: 0, key: 'r:1:0', callId: 'c1', name: 'look', input: { at: 1 } }],
    })
    expect(state).toMatchObject({ status: 'tools', emitted: 0 })
    expect(state.results).toEqual([
      null,
      {
        callId: 'c2',
        name: 'jump',
        kind: 'error',
        output: { code: 'unknown_tool', message: 'Unknown tool: jump' },
      },
      {
        callId: 'c3',
        name: 'look',
        kind: 'error',
        output: { code: 'input_invalid', message: 'Invalid input: not valid JSON' },
      },
    ])
  })

  it('emits tool results in call order as they settle, then starts the next step', () => {
    const toolsRunning = feed(started(2).state, [
      ...toolCalls(['c1', 'look', '1'], ['c2', 'look', '2']),
      { type: 'model-ended' },
    ]).state
    const second = transition(toolsRunning, {
      type: 'tool-settled',
      index: 1,
      outcome: { type: 'returned', value: 'two' },
    })
    expect(second.commands).toEqual([])
    const first = transition(second.state, {
      type: 'tool-settled',
      index: 0,
      outcome: { type: 'threw', error: { name: 'Error', message: 'no' } },
    })
    const results = [
      {
        callId: 'c1',
        name: 'look',
        kind: 'error',
        output: { code: 'tool_failed', message: 'Error: no' },
      },
      { callId: 'c2', name: 'look', kind: 'value', output: 'two' },
    ] as const
    expect(first.commands.slice(0, 3)).toEqual([
      { type: 'emit', event: { type: 'tool.result', result: results[0] } },
      { type: 'emit', event: { type: 'tool.result', result: results[1] } },
      { type: 'emit', event: { type: 'step.started', step: 2 } },
    ])
    expect(first.commands[3]).toMatchObject({ type: 'call-model', request: { tools: [look] } })
    expect(first.state).toMatchObject({ status: 'model', step: 2, results: [], emitted: 0 })
    expect(first.state.messages.at(-1)).toEqual({
      role: 'tool',
      content: results.map((result) => ({ type: 'tool-result', ...result })),
    })
  })

  it('reports failed validation, ends with max_steps after the last step, and ignores unknown settlements', () => {
    const toolsRunning = feed(started(1).state, [
      ...toolCalls(['c1', 'look', '{}']),
      { type: 'model-ended' },
    ]).state
    expect(
      transition(toolsRunning, {
        type: 'tool-settled',
        index: 5,
        outcome: { type: 'returned', value: 1 },
      }),
    ).toEqual({ state: toolsRunning, commands: [] })
    const { state, commands } = transition(toolsRunning, {
      type: 'tool-settled',
      index: 0,
      outcome: { type: 'invalid', issues: ['a is missing', 'b is extra'] },
    })
    expect(commands.map((command) => command.type === 'emit' && command.event)).toEqual([
      {
        type: 'tool.result',
        result: {
          callId: 'c1',
          name: 'look',
          kind: 'error',
          output: { code: 'input_invalid', message: 'Invalid input: a is missing; b is extra' },
        },
      },
      { type: 'run.finished', stopReason: 'max_steps' },
    ])
    expect(state.status).toBe('finished')
  })

  it('ends with aborted at start without a model call, and after an aborted model call charges it', () => {
    const fresh = initialRunState('a', [user], { budget: { maxSteps: 1 }, tools: [look] })
    const atStart = transition(fresh, {
      type: 'start',
      runId: 'r',
      at: 7,
      model: 'm',
      aborted: true,
    })
    expect(atStart.commands).toEqual([
      { type: 'emit', event: { type: 'run.started', runId: 'r', agent: 'a', model: 'm' } },
      { type: 'emit', event: { type: 'run.finished', stopReason: 'aborted' } },
    ])
    expect(atStart.state).toMatchObject({ status: 'finished', step: 0 })

    const streaming = feed(started().state, [
      { type: 'model-part', messageId: 'm', part: { type: 'text-delta', delta: 'He' } },
    ]).state
    const usage = { inputTokens: requestByteLength(request), outputTokens: 0, estimated: true }
    const charged = transition(streaming, { type: 'model-aborted' })
    expect(charged.commands).toEqual([
      { type: 'emit', event: { type: 'usage', usage } },
      { type: 'emit', event: { type: 'run.finished', stopReason: 'aborted' } },
    ])
    expect(charged.state).toMatchObject({ status: 'finished', usage, messages: [user] })
  })

  it('ends with aborted when the signal fires outside a model call, and ignores late tool results', () => {
    const toolsRunning = feed(started(2).state, [
      ...toolCalls(['c1', 'look', '{}']),
      { type: 'model-ended' },
    ]).state
    const aborted = transition(toolsRunning, { type: 'aborted' })
    expect(aborted).toEqual({
      state: { ...toolsRunning, status: 'finished' },
      commands: [{ type: 'emit', event: { type: 'run.finished', stopReason: 'aborted' } }],
    })
    const late = transition(aborted.state, {
      type: 'tool-settled',
      index: 0,
      outcome: { type: 'returned', value: 'late' },
    })
    expect(late).toEqual({ state: aborted.state, commands: [] })
  })

  it('goes straight to the next step when every tool call settles at once', () => {
    const { commands } = feed(started(2).state, [
      ...toolCalls(['c1', 'fly', '{}']),
      { type: 'model-ended' },
    ])
    expect(
      commands.map((command) => (command.type === 'emit' ? command.event.type : command.type)),
    ).toEqual(['usage', 'tool.call', 'tool.result', 'step.started', 'call-model'])
  })
})

describe('transition with middleware', () => {
  const text = (delta: string): LoopInput[] => [
    { type: 'model-part', messageId: 'm', part: { type: 'text-delta', delta } },
    { type: 'model-part', messageId: 'm', part: { type: 'finish', finishReason: stop } },
    { type: 'model-ended' },
  ]

  it('consults beforeModel before the step starts; guide adds a user message, then calls the model', () => {
    const { state, commands } = started(2, ['beforeModel'])
    expect(state.status).toBe('deciding')
    expect(commands.slice(1)).toEqual([{ type: 'consult', hook: 'beforeModel', step: 1 }])
    const guided = transition(state, {
      type: 'decided',
      consult: consultOf(commands),
      decision: { kind: 'guide', feedback: 'Be kind.' },
    })
    expect(kinds(guided.commands)).toEqual(['decision', 'step.started', 'call-model'])
    expect(guided.state.messages.at(-1)).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Be kind.' }],
    })
  })

  it('holds the charged reply for afterModel; deny ends with denied, proceed keeps the reply', () => {
    const replied = feed(started(1, ['afterModel']).state, text('Hi'))
    expect(kinds(replied.commands)).toEqual(['text.delta', 'usage', 'consult'])
    const consult = consultOf(replied.commands)
    expect(consult).toMatchObject({
      hook: 'afterModel',
      reply: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
    })
    const denied = transition(replied.state, {
      type: 'decided',
      consult,
      decision: { kind: 'deny', reason: 'rude' },
    })
    expect(denied.commands.at(-1)).toEqual({
      type: 'emit',
      event: { type: 'run.finished', stopReason: 'denied' },
    })
    expect(denied.state.reply).toEqual({ text: '', toolCalls: [] })
    const kept = transition(replied.state, {
      type: 'decided',
      consult,
      decision: { kind: 'proceed' },
    })
    expect(kept.commands).toEqual([
      { type: 'emit', event: { type: 'run.finished', stopReason: 'end', output: 'Hi' } },
    ])
  })

  it('ends the run with run.error carrying LugosConfigError when afterModel or afterTool interrupts', () => {
    const replied = feed(started(1, ['afterModel']).state, text('Hi'))
    const interrupt = { kind: 'interrupt', reason: 'ask' } as const
    const fromModel = transition(replied.state, {
      type: 'decided',
      consult: consultOf(replied.commands),
      decision: interrupt,
    })
    const running = feed(started(1, ['afterTool']).state, [
      ...toolCalls(['c1', 'look', '{}']),
      { type: 'model-ended' },
    ])
    const settled = transition(running.state, {
      type: 'tool-settled',
      index: 0,
      outcome: { type: 'returned', value: 1 },
    })
    const fromTool = transition(settled.state, {
      type: 'decided',
      consult: consultOf(settled.commands),
      decision: interrupt,
    })
    for (const [hook, ended] of [
      ['afterModel', fromModel],
      ['afterTool', fromTool],
    ] as const) {
      expect(kinds(ended.commands)).toEqual(['decision', 'run.error'])
      expect(ended.commands.at(-1)).toEqual({
        type: 'emit',
        event: {
          type: 'run.error',
          error: {
            name: 'LugosConfigError',
            code: 'config_invalid',
            message: `${hook} cannot interrupt a run`,
          },
        },
      })
      expect(ended.state.status).toBe('finished')
    }
  })

  it('replaces a tool result by afterTool: deny gives a denied result, guide the feedback, proceed keeps it', () => {
    const running = feed(started(2, ['afterTool']).state, [
      ...toolCalls(['c1', 'look', '{}'], ['c2', 'look', '{}'], ['c3', 'look', '{}']),
      { type: 'model-ended' },
    ]).state
    const decisions = [
      { kind: 'deny', reason: 'secret' },
      { kind: 'guide', feedback: 'try again' },
      { kind: 'proceed' },
    ] as const
    let state = running
    const commands: Command[] = []
    decisions.forEach((decision, index) => {
      const settled = transition(state, {
        type: 'tool-settled',
        index,
        outcome: { type: 'returned', value: index },
      })
      const decided = transition(settled.state, {
        type: 'decided',
        consult: consultOf(settled.commands),
        decision,
      })
      state = decided.state
      commands.push(...decided.commands)
    })
    expect(state.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          callId: 'c1',
          name: 'look',
          kind: 'denied',
          output: { code: 'denied', message: 'secret' },
        },
        { type: 'tool-result', callId: 'c2', name: 'look', kind: 'value', output: 'try again' },
        { type: 'tool-result', callId: 'c3', name: 'look', kind: 'value', output: 2 },
      ],
    })
    expect(kinds(commands).filter((kind) => kind === 'decision')).toHaveLength(2)
  })

  it('runs the tool calls cleared by beforeTool once every decision of the batch is in', () => {
    const replied = feed(started(2, ['beforeTool']).state, [
      ...toolCalls(['c1', 'look', '{}'], ['c2', 'fly', '{}'], ['c3', 'look', '{"a":1}']),
      { type: 'model-ended' },
    ])
    const consults = replied.commands.filter((command) => command.type === 'consult')
    expect(kinds(replied.commands)).toEqual([
      'usage',
      'tool.call',
      'tool.call',
      'tool.call',
      'consult',
      'consult',
    ])
    const [first, second] = consults
    if (first?.type !== 'consult' || second?.type !== 'consult') throw new Error('two consults')
    const one = transition(replied.state, {
      type: 'decided',
      consult: first,
      decision: { kind: 'proceed' },
    })
    expect(one.commands).toEqual([])
    const two = transition(one.state, {
      type: 'decided',
      consult: second,
      decision: { kind: 'proceed' },
    })
    expect(two.commands).toEqual([
      {
        type: 'run-tools',
        step: 1,
        calls: [
          { index: 0, key: 'r:1:0', callId: 'c1', name: 'look', input: {} },
          { index: 2, key: 'r:1:2', callId: 'c3', name: 'look', input: { a: 1 } },
        ],
      },
    ])
    expect(two.state).toMatchObject({ status: 'tools', cleared: [] })
  })
})

describe('transition with interrupts', () => {
  const batch = (hooks: readonly HookName[] = []) =>
    feed(started(2, hooks).state, [
      ...toolCalls(['c1', 'look', '{"to":1}'], ['c2', 'look', '{}']),
      { type: 'model-ended' },
    ])
  const send = { callId: 'c1', name: 'look', input: '{"to":1}' }
  const seen = { callId: 'c2', name: 'look', kind: 'value', output: 'seen' } as const

  it('interrupts once no tool call of the batch is open, with the state of the run', () => {
    const asked = transition(batch().state, {
      type: 'tool-settled',
      index: 0,
      outcome: { type: 'approval', requestId: 'q1', effect: 'read' },
    })
    expect(asked.commands).toEqual([])
    const { state, commands } = transition(asked.state, {
      type: 'tool-settled',
      index: 1,
      outcome: { type: 'returned', value: 'seen' },
    })
    const request = { requestId: 'q1', reason: 'look needs approval', call: send, effect: 'read' }
    const usage = { inputTokens: expect.any(Number), outputTokens: 0, estimated: true }
    expect(commands).toEqual([
      {
        type: 'emit',
        event: {
          type: 'interrupt',
          request,
          state: {
            version: 1,
            runId: 'r',
            agent: 'a',
            messages: state.messages,
            step: 1,
            usage,
            pendingToolCalls: [send],
            toolResults: [seen],
            approvals: [request],
          },
        },
      },
      { type: 'emit', event: { type: 'run.finished', stopReason: 'interrupted' } },
    ])
  })

  it('turns an interrupt from beforeModel or beforeTool into a request with the id the shell gave, and the tool effect for beforeTool', () => {
    const before = started(1, ['beforeModel'])
    const fromModel = transition(before.state, {
      type: 'decided',
      consult: consultOf(before.commands),
      decision: { kind: 'interrupt', reason: 'confirm' },
      requestId: 'q1',
    })
    expect(kinds(fromModel.commands)).toEqual(['decision', 'interrupt', 'run.finished'])
    expect(fromModel.commands[1]).toMatchObject({ event: { state: { step: 0 } } })
    expect(fromModel.commands[1]).toHaveProperty('event.request', {
      requestId: 'q1',
      reason: 'confirm',
    })

    const tools = batch(['beforeTool'])
    const [first, second] = tools.commands.filter((command) => command.type === 'consult')
    if (first?.type !== 'consult' || second?.type !== 'consult') throw new Error('two consults')
    const asked = feed(tools.state, [
      {
        type: 'decided',
        consult: first,
        decision: { kind: 'interrupt', reason: 'sure?' },
        requestId: 'q2',
        effect: 'write',
      },
      { type: 'decided', consult: second, decision: { kind: 'proceed' } },
    ])
    expect(kinds(asked.commands)).toEqual(['decision', 'run-tools'])
    const done = transition(asked.state, {
      type: 'tool-settled',
      index: 1,
      outcome: { type: 'returned', value: 'seen' },
    })
    expect(done.commands[0]).toMatchObject({ event: { type: 'interrupt' } })
    expect(done.commands[0]).toHaveProperty('event.request', {
      requestId: 'q2',
      reason: 'sure?',
      call: send,
      effect: 'write',
    })
  })

  it('resumes a restored state: an approved tool call runs without a new approval, a denied one gets a denied result', () => {
    const interrupted = feed(batch().state, [
      {
        type: 'tool-settled',
        index: 0,
        outcome: { type: 'approval', requestId: 'q1', effect: 'read' },
      },
      { type: 'tool-settled', index: 1, outcome: { type: 'returned', value: 'seen' } },
    ]).commands.find((command) => command.type === 'emit' && command.event.type === 'interrupt')
    if (interrupted?.type !== 'emit' || interrupted.event.type !== 'interrupt')
      throw new Error('no interrupt')
    const restored = restoreRunState('a', interrupted.event.state, {
      budget: { maxSteps: 2 },
      tools: [look],
    })
    const resume = (answer: 'approved' | 'denied') =>
      transition(restored, {
        type: 'start',
        runId: 'r',
        at: 9,
        model: 'm',
        approvals: { q1: { answer } },
      })
    expect(resume('approved').commands).toEqual([
      { type: 'emit', event: { type: 'run.started', runId: 'r', agent: 'a', model: 'm' } },
      {
        type: 'run-tools',
        step: 1,
        calls: [
          { index: 0, key: 'r:1:0', callId: 'c1', name: 'look', input: { to: 1 }, approved: true },
        ],
      },
    ])
    const denied = {
      callId: 'c1',
      name: 'look',
      kind: 'denied',
      output: { code: 'denied', message: 'The approver denied this call.' },
    }
    expect(resume('denied').commands.slice(1, 4)).toEqual([
      { type: 'emit', event: { type: 'tool.result', result: denied } },
      { type: 'emit', event: { type: 'tool.result', result: seen } },
      { type: 'emit', event: { type: 'step.started', step: 2 } },
    ])
  })

  it('runs an approved call with its edited input and wraps a value only; a coded outcome keeps its code', () => {
    const interrupted = feed(batch().state, [
      {
        type: 'tool-settled',
        index: 0,
        outcome: { type: 'approval', requestId: 'q1', effect: 'read' },
      },
      { type: 'tool-settled', index: 1, outcome: { type: 'returned', value: 'seen' } },
    ]).commands.find((command) => command.type === 'emit' && command.event.type === 'interrupt')
    if (interrupted?.type !== 'emit' || interrupted.event.type !== 'interrupt')
      throw new Error('no interrupt')
    const restored = restoreRunState('a', interrupted.event.state, {
      budget: { maxSteps: 2 },
      tools: [look],
    })
    const resumed = (input: JsonValue) =>
      transition(restored, {
        type: 'start',
        runId: 'r',
        at: 9,
        model: 'm',
        approvals: { q1: { answer: 'approved', input } },
      })
    for (const input of [{ to: 2 }, null]) {
      const { state, commands } = resumed(input)
      expect(commands.at(-1)).toEqual({
        type: 'run-tools',
        step: 1,
        calls: [{ index: 0, key: 'r:1:0', callId: 'c1', name: 'look', input, approved: true }],
      })
      const settled = transition(state, {
        type: 'tool-settled',
        index: 0,
        outcome: { type: 'returned', value: 'sent' },
      })
      expect(settled.commands[0]).toEqual({
        type: 'emit',
        event: {
          type: 'tool.result',
          result: {
            callId: 'c1',
            name: 'look',
            kind: 'value',
            output: { editedInput: input, output: 'sent' },
          },
        },
      })
      expect(settled.state.edits).toEqual({})
    }
    const coded = transition(resumed({ to: 2 }).state, {
      type: 'tool-settled',
      index: 0,
      outcome: { type: 'coded', code: 'tool_timeout', message: 'slow' },
    })
    expect(coded.commands[0]).toMatchObject({
      event: { result: { kind: 'error', output: { code: 'tool_timeout', message: 'slow' } } },
    })
  })

  it('resumes a run interrupted before a model call: approved calls the model, denied ends with denied', () => {
    const before = started(1, ['beforeModel'])
    const asked = transition(before.state, {
      type: 'decided',
      consult: consultOf(before.commands),
      decision: { kind: 'interrupt', reason: 'confirm' },
      requestId: 'q1',
    })
    const event = asked.commands[1]
    if (event?.type !== 'emit' || event.event.type !== 'interrupt') throw new Error('no interrupt')
    const restored = restoreRunState('a', event.event.state, {
      budget: { maxSteps: 1 },
      tools: [look],
    })
    const resume = (answer: 'approved' | 'denied') =>
      kinds(
        transition(restored, {
          type: 'start',
          runId: 'r',
          at: 9,
          model: 'm',
          approvals: { q1: { answer } },
        }).commands,
      )
    expect(resume('approved')).toEqual(['run.started', 'step.started', 'call-model'])
    expect(resume('denied')).toEqual(['run.started', 'run.finished'])
  })
})

const stop = { unified: 'stop' } as const

function toolCalls(...calls: readonly (readonly [string, string, string])[]): LoopInput[] {
  return [
    ...calls.map(
      ([callId, name, input]): LoopInput => ({
        type: 'model-part',
        messageId: 'm',
        part: { type: 'tool-call', callId, name, input },
      }),
    ),
    {
      type: 'model-part',
      messageId: 'm',
      part: { type: 'finish', finishReason: { unified: 'tool-calls' } },
    },
  ]
}
