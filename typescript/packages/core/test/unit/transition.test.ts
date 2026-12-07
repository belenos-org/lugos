// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import { requestByteLength } from '../../src/domain/model-call.ts'
import type { RunState } from '../../src/domain/run-state.ts'
import { initialRunState } from '../../src/domain/run-state.ts'
import type { Command, LoopInput, Transition } from '../../src/domain/transition.ts'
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
const started = () =>
  transition(initialRunState('a', [user], { budget: { maxSteps: 1 }, tools: [look], hooks: [] }), {
    type: 'start',
    runId: 'r',
    at: 7,
    model: 'm',
  })
const kinds = (commands: readonly Command[]) =>
  commands.map((command) => (command.type === 'emit' ? command.event.type : command.type))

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
  // Guards an invariant no public seam shows: once a run has ended, a later input (here a
  // model-ended after a failure) changes nothing (fault ch-inputs-after-end-not-ignored).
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
})
