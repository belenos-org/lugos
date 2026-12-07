// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check a model adapter you wrote, or a hand-written ModelPort, with modelPortContract
// (docs/guides/testing.md, "The steps", step 5). The cases are runner-agnostic `{ name, run }`
// values: register each with your runner; `run` rejects with the rule the port broke. A provider
// over HTTP records its cassettes for exactly the requests of `modelPortScenarios`.
import { defineAgent, type ModelPort, type Tool } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import {
  type ContractCase,
  type ModelPortScenario,
  modelPortContract,
  modelPortScenarios,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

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

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

describe('given a hand-written ModelPort, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of modelPortContract(() => handWritten)) it(name, run)
})

describe('check a model port with the contract', () => {
  it('FR-EP3: given a ModelPort written in the test in about 20 lines, importing nothing from a provider package, when modelPortContract runs on it and then an agent runs one tool call with it, then every case passes and the run ends end', async () => {
    const cases = modelPortContract(() => handWritten)
    expect(cases.length).toBeGreaterThanOrEqual(4)
    expect(await failing(cases)).toEqual([])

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

  it('FR-A4: given modelPortContract and its fixed scenarios, when it runs against fakeModel and against a planted port that emits a part after finish, then fakeModel passes every case and the planted port fails the ordering case', async () => {
    expect(modelPortScenarios.map((scenario) => scenario.name)).toEqual([
      'text reply',
      'tool-call reply',
    ])
    expect(await failing(modelPortContract((scenario) => fakeModel([scenario.reply])))).toEqual([])

    const late = await failing(
      modelPortContract((scenario) =>
        fakeModel([[...scenario.reply, { type: 'text-delta', delta: 'late' }]], {
          id: 'planted:after-finish',
        }),
      ),
    )
    expect(late.length).toBeGreaterThan(0)
    expect(
      late.every((name) => name.includes('its last part is its only finish or error part')),
    ).toBe(true)
  })

  it('given an adapter that parses the tool-call input instead of passing the text through, when the contract runs, then only the tool-call case fails, with the rule it broke', async () => {
    const parsing = (scenario: ModelPortScenario): ModelPort => ({
      id: 'acme:parsing',
      async *stream(request) {
        for (const part of scenario.reply) {
          request.signal.throwIfAborted()
          // The bug: the port turns the model's text into an object. The loop validates input.
          yield part.type === 'tool-call' ? { ...part, input: JSON.parse(part.input) } : part
        }
      },
    })
    const cases = modelPortContract(parsing)
    expect(await failing(cases)).toEqual([expect.stringMatching(/whose input is a string/)])
    const toolCase = cases.find((c) => c.name.includes('whose input is a string'))
    await expect(toolCase?.run()).rejects.toThrow('tool-call call-1: input is object, not a string')
  })

  it('given the scenarios, when a provider records its cassettes, then each gives a request without a signal and a reply that passes every case; the tool-call reply thinks first', () => {
    const [text, tool] = modelPortScenarios
    expect(text?.request.tools).toEqual([])
    expect(tool?.request.toolChoice).toEqual({ type: 'tool', name: 'get_weather' })
    // The forced tool is the one the request offers.
    expect(tool?.request.tools.map((offered) => offered.name)).toEqual(['get_weather'])
    expect(tool?.reply.map((part) => part.type)).toEqual(['provider-data', 'tool-call', 'finish'])
    for (const scenario of modelPortScenarios) expect('signal' in scenario.request).toBe(false)
    expectTypeOf(modelPortScenarios).toEqualTypeOf<readonly ModelPortScenario[]>()
    expectTypeOf(modelPortContract).returns.toEqualTypeOf<ContractCase[]>()
  })
})
