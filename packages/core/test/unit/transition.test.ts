// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import { requestByteLength } from '../../src/domain/model-call.ts'
import type { RunState } from '../../src/domain/run-state.ts'
import { initialRunState } from '../../src/domain/run-state.ts'
import type { LoopInput } from '../../src/domain/transition.ts'
import { transition } from '../../src/domain/transition.ts'

const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }] }
const look = { name: 'look', description: 'Looks.', inputSchema: { type: 'object' } }
const request = {
  messages: [user],
  tools: [look],
  toolChoice: 'auto' as const,
  responseFormat: { type: 'text' as const },
}
const started = (maxSteps = 1) =>
  transition(initialRunState('a', [user], { budget: { maxSteps }, tools: [look] }), {
    type: 'start',
    runId: 'r',
    at: 7,
  })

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
      { type: 'emit', event: { type: 'run.started', runId: 'r', agent: 'a' } },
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

  it('ends with run.error on an error part or a failed model call, and ignores later inputs', () => {
    const fromPart = feed(started().state, [
      { type: 'model-part', messageId: 'm', part: { type: 'error', error: new TypeError('bad') } },
    ])
    expect(fromPart.commands).toEqual([
      { type: 'emit', event: { type: 'run.error', error: { name: 'TypeError', message: 'bad' } } },
    ])
    const error = { name: 'ProviderError', message: 'down', code: '503' }
    const failed = feed(started().state, [{ type: 'model-failed', error }, { type: 'model-ended' }])
    expect(failed.commands).toEqual([{ type: 'emit', event: { type: 'run.error', error } }])
    expect(failed.state.status).toBe('finished')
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
      calls: [{ index: 0, callId: 'c1', name: 'look', input: { at: 1 } }],
    })
    expect(state).toMatchObject({ status: 'tools', emitted: 0 })
    expect(state.results).toEqual([
      null,
      { callId: 'c2', name: 'jump', kind: 'error', output: 'Unknown tool: jump' },
      { callId: 'c3', name: 'look', kind: 'error', output: 'Invalid input: not valid JSON' },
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
      { callId: 'c1', name: 'look', kind: 'error', output: 'Error: no' },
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
          output: 'Invalid input: a is missing; b is extra',
        },
      },
      { type: 'run.finished', stopReason: 'max_steps' },
    ])
    expect(state.status).toBe('finished')
  })

  it('ends with aborted at start without a model call, and after an aborted model call charges it', () => {
    const fresh = initialRunState('a', [user], { budget: { maxSteps: 1 }, tools: [look] })
    const atStart = transition(fresh, { type: 'start', runId: 'r', at: 7, aborted: true })
    expect(atStart.commands).toEqual([
      { type: 'emit', event: { type: 'run.started', runId: 'r', agent: 'a' } },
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
