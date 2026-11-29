// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { RunState } from '../../src/domain/run-state.ts'
import { initialRunState } from '../../src/domain/run-state.ts'
import type { LoopInput } from '../../src/domain/transition.ts'
import { transition } from '../../src/domain/transition.ts'

const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }] }
const started = () => transition(initialRunState('a', [user]), { type: 'start', runId: 'r', at: 7 })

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
          tools: [],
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

  it('keeps tool calls in the assistant message and marks unreported usage as estimated', () => {
    const { state, commands } = feed(started().state, [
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
      event: { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, estimated: true } },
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
})
