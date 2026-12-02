// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The `ask` tool against MCP's form schema (ADR 0007, section 4): FR-ASK3, through real agent
// runs. FR-ASK4 is carried by test/usage/ask-the-user-a-question.test.ts.
import type { AgentEvent, JsonValue, ModelStreamPart } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { askTool } from '../../src/index.ts'
import { collect, interrupts, stopReasonOf, textTurn } from '../support/runs.ts'

/** A reply that calls the named tools with the given inputs, in order. */
function callTurn(calls: readonly (readonly [string, JsonValue])[]): ModelStreamPart[] {
  return [
    ...calls.map(
      ([name, input], index): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${name}-${index + 1}`,
        name,
        input: JSON.stringify(input),
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 10, outputTokens: 5 },
    },
  ]
}

const toolResults = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

/** One property of each MCP primitive and enum schema kind, as MCP 2026-07-28 spells them. */
const primitives: Record<string, JsonValue> = {
  email: { type: 'string', format: 'email' },
  uri: { type: 'string', format: 'uri' },
  date: { type: 'string', format: 'date' },
  dateTime: { type: 'string', format: 'date-time', title: 'When', description: 'A time.' },
  text: { type: 'string', minLength: 1, maxLength: 40, default: 'Ana' },
  number: { type: 'number', minimum: 0, maximum: 10.5, default: 1.5 },
  integer: { type: 'integer', minimum: 1, maximum: 5 },
  boolean: { type: 'boolean', default: true },
  untitledSingle: { type: 'string', enum: ['red', 'green'], default: 'red' },
  titledSingle: {
    type: 'string',
    oneOf: [
      { const: 'r', title: 'Red' },
      { const: 'g', title: 'Green' },
    ],
  },
  untitledMulti: {
    type: 'array',
    minItems: 1,
    maxItems: 2,
    items: { type: 'string', enum: ['a', 'b', 'c'] },
    default: ['a'],
  },
  titledMulti: { type: 'array', items: { anyOf: [{ const: 'a', title: 'A' }] } },
  legacy: { type: 'string', enum: ['x', 'y'], enumNames: ['Ex', 'Why'] },
}

const form = (properties: Record<string, JsonValue>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required: [...required],
})

const valid = Object.entries(primitives).map(([key, schema]) => ({
  message: `Give ${key}.`,
  requestedSchema: form({ [key]: schema }, [key]),
}))

const name = form({ name: { type: 'string' } })
const invalid: readonly JsonValue[] = [
  {
    message: 'Nested.',
    requestedSchema: form({
      address: { type: 'object', properties: { city: { type: 'string' } } },
    }),
  },
  {
    message: 'Objects.',
    requestedSchema: form({
      people: { type: 'array', items: { type: 'object', properties: { n: { type: 'string' } } } },
    }),
  },
  { message: 'Ref.', requestedSchema: form({ name: { $ref: '#/$defs/name' } }) },
  { message: 'Pattern.', requestedSchema: form({ name: { type: 'string', pattern: '^a' } }) },
  { message: 'Format.', requestedSchema: form({ ip: { type: 'string', format: 'ipv4' } }) },
  { mode: 'url', message: 'Url.', requestedSchema: name },
  { message: 'Pre-filled.', requestedSchema: name, content: { name: 'Ana' } },
]

describe('askTool', () => {
  it("FR-ASK3: given askTool() in an agent, scripted ask calls whose requestedSchema uses each MCP primitive (string with each format, number, integer, boolean, untitled and titled single-select, untitled and titled multi-select, legacy enumNames), and calls with a nested object property, an array of objects, a $ref, an unknown keyword, a format outside MCP's list, mode: 'url', or an extra input key such as content, when they run, then each valid call interrupts, with elicitation { message, requestedSchema } equal to the input, and each invalid call gets an input_invalid result, the run continues, and nothing interrupts", async () => {
    const asking = defineAgent({
      name: 'assistant',
      model: fakeModel([callTurn(valid.map((input) => ['ask', input])), textTurn('Not asked.')]),
      tools: [askTool()],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds('a-'),
    })
    const asked = await collect(asking.run('Ask me.'))
    expect(stopReasonOf(asked)).toBe('interrupted')
    expect(interrupts(asked).map(({ request }) => request.elicitation)).toEqual(valid)
    for (const { request } of interrupts(asked)) {
      expect(request).toMatchObject({ effect: 'read', call: { name: 'ask' } })
    }

    const model = fakeModel([
      callTurn(invalid.map((input) => ['ask', input])),
      textTurn('I will not ask.'),
    ])
    const refusing = defineAgent({
      name: 'assistant',
      model,
      tools: [askTool()],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds('b-'),
    })
    const refused = await collect(refusing.run('Ask me.'))
    expect(interrupts(refused)).toEqual([])
    expect(stopReasonOf(refused)).toBe('end')
    const results = toolResults(refused)
    expect(results).toHaveLength(invalid.length)
    for (const result of results) {
      expect(result).toMatchObject({ kind: 'error', output: { code: 'input_invalid' } })
    }
    expect(model.requests).toHaveLength(2)
  })
})
