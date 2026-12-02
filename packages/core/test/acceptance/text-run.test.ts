// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { fixedClock, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'

describe('a text run', () => {
  it('FR-C1: given an agent whose model streams text, when run is iterated, then events arrive as run.started, step.started, text.delta…, usage, run.finished { end } and result.output is the concatenated text', async () => {
    const model = scriptedModel([textTurn(['Hello', ', ', 'world'], 12, 3)])
    const agent = defineAgent({
      name: 'greeter',
      instructions: 'Greet the user.',
      model,
      budget: { maxSteps: 1 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })

    const run = agent.run('Hi')
    const events: AgentEvent[] = []
    for await (const event of run) events.push(event)

    expect(events).toEqual([
      { type: 'run.started', runId: 'id-1', agent: 'greeter', model: 'test:scripted' },
      { type: 'step.started', step: 1 },
      { type: 'text.delta', messageId: 'id-2', delta: 'Hello' },
      { type: 'text.delta', messageId: 'id-2', delta: ', ' },
      { type: 'text.delta', messageId: 'id-2', delta: 'world' },
      { type: 'usage', usage: { inputTokens: 12, outputTokens: 3 } },
      { type: 'run.finished', stopReason: 'end', output: 'Hello, world' },
    ])
    const result = await run.result
    expect(result.output).toBe('Hello, world')
    expect(result.stopReason).toBe('end')
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 3 })
    expect(model.requests[0]?.messages).toEqual([
      { role: 'system', content: 'Greet the user.' },
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    ])
  })
})
