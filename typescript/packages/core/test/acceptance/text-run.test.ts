// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ContentPart } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { png } from '../support/media.ts'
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

// A run input of parts (M20, ADR 0025 §5): images and files in the user message.
describe('a run from parts', () => {
  it('FR-MED1: given one string, then the parts [text, image png data, image webp url, file pdf data with filename, file pdf url], when agent.run(input) runs with a scripted model, then the string gives the same user message as before M20, the parts reach the model request unchanged and in order, and the run ends end', async () => {
    const model = scriptedModel([textTurn(['ok']), textTurn(['ok'])])
    const budget = { maxSteps: 1 }
    const agent = defineAgent({
      name: 'a',
      instructions: 'Describe.',
      model,
      budget,
      clock: fixedClock(),
      ids: sequentialIds(),
    })

    expect((await agent.run('Hello').result).stopReason).toBe('end')
    expect(model.requests[0]?.messages).toEqual([
      { role: 'system', content: 'Describe.' },
      { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
    ])

    const parts: ContentPart[] = [
      { type: 'text', text: 'What do these show?' },
      png,
      { type: 'image', mediaType: 'image/webp', url: 'https://example.test/a.webp' },
      { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', data: 'JVBERi0xLjQK' },
      { type: 'file', mediaType: 'application/pdf', url: 'https://example.test/report.pdf' },
    ]
    const sent = JSON.stringify(parts)
    const result = await agent.run(parts).result
    expect(result.stopReason).toBe('end')
    expect(model.requests[1]?.messages).toEqual([
      { role: 'system', content: 'Describe.' },
      { role: 'user', content: parts },
    ])
    expect(JSON.stringify(model.requests[1]?.messages[1]?.content)).toBe(sent)
  })
})
