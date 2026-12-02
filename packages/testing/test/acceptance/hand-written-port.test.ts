// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EP3 (ADR 0012, section 6): a ModelPort written by hand, importing nothing from a provider
// package, passes modelPortContract and drives an agent through one tool call.
import type { ModelPort, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { modelPortContract } from '../../src/contracts.ts'
import { fixedClock, sequentialIds } from '../../src/index.ts'

/** Calls the first tool once, with the city it is asked about, then answers in text. */
const handWritten: ModelPort = {
  id: 'hand:written',
  async *stream(request) {
    request.signal.throwIfAborted()
    const tool = request.tools[0]
    if (tool !== undefined && !request.messages.some((message) => message.role === 'tool')) {
      yield { type: 'provider-data', source: 'hand/written', data: { thought: 'a tool is due' } }
      yield { type: 'tool-call', callId: 'call-1', name: tool.name, input: '{"city":"Paris"}' }
      yield { type: 'finish', finishReason: { unified: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', delta: 'pong' }
    yield { type: 'finish', finishReason: { unified: 'stop' }, usage: { outputTokens: 1 } }
  },
}

describe('a hand-written model port', () => {
  it('FR-EP3: given a ModelPort written in the test in about 20 lines, importing nothing from a provider package, when modelPortContract runs on it and then an agent runs one tool call with it, then every case passes and the run ends end', async () => {
    const cases = modelPortContract(() => handWritten)
    expect(cases.length).toBeGreaterThanOrEqual(4)
    for (const { run } of cases) await run()

    const asked: unknown[] = []
    const weather: Tool = {
      name: 'get_weather',
      description: 'Returns the current weather in a city.',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
      effect: 'read',
      execute: (input) => {
        asked.push(input)
        return 'sunny'
      },
    }
    const agent = defineAgent({
      name: 'a',
      model: handWritten,
      tools: [weather],
      budget: { maxSteps: 3 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const result = await agent.run('Weather in Paris?').result
    expect(asked).toEqual([{ city: 'Paris' }])
    expect(result).toMatchObject({ stopReason: 'end', output: 'pong' })
  })
})
