// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: define a tool from a schema, so the model sees its JSON Schema and only valid input runs.
// The guide runs a complete program with two tools:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#a-complete-program
// This file shows what the model receives and what reaches `execute`.
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'

// `days` has a default: the model may omit it, and `execute` receives 1.
const tripInput = z.object({ city: z.string(), days: z.number().int().default(1) })

/** The tool, and the inputs its `execute` received, so each test builds its own. */
function planTripTool() {
  const received: unknown[] = []
  const planTrip = defineTool({
    name: 'plan_trip',
    description: 'Plan a trip to a city.',
    input: tripInput,
    effect: 'read',
    execute: ({ city, days }) => {
      received.push({ city, days })
      return `${days} day(s) in ${city}`
    },
  })
  return { planTrip, received }
}

/** A scripted model that makes one tool call with `input`, then answers. */
function scriptedModel(input: string) {
  return fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'plan_trip', input },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Here is your plan.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ])
}

describe('define a tool from a schema', () => {
  it('FR-TL1: given a tool defined from a zod schema with a defaulted field, when an agent runs it with valid input, then the model sees its name, its description and the draft 2020-12 input form where the default is optional, and execute receives the default', async () => {
    const { planTrip, received } = planTripTool()
    const model = scriptedModel('{"city":"Lyon"}')
    const agent = defineAgent({
      name: 'planner',
      model,
      tools: [planTrip],
      budget: { maxSteps: 3 },
    })

    const result = await agent.run('Plan a trip to Lyon.').result

    // The model receives the tool as written: its name, its description and its JSON Schema.
    expect(model.requests[0]?.tools).toEqual([
      {
        name: 'plan_trip',
        description: 'Plan a trip to a city.',
        inputSchema: planTrip.inputSchema,
      },
    ])
    expect(planTrip.inputSchema).toMatchObject({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      required: ['city'], // `days` has a default, so the model may leave it out
    })
    expect(received).toEqual([{ city: 'Lyon', days: 1 }])
    expect(result.output).toBe('Here is your plan.')
  })

  it('FR-TL1: given a tool defined from a schema, when the model sends input of the wrong shape, then the tool call returns an input_invalid error result to the model and execute never runs', async () => {
    const { planTrip, received } = planTripTool()
    const model = scriptedModel('{"city":3}')
    const agent = defineAgent({
      name: 'planner',
      model,
      tools: [planTrip],
      budget: { maxSteps: 3 },
    })

    const results = []
    const run = agent.run('Plan a trip.')
    for await (const event of run) if (event.type === 'tool.result') results.push(event.result)

    expect(results).toMatchObject([{ kind: 'error', output: { code: 'input_invalid' } }])
    expect(received).toEqual([])
    expect((await run.result).stopReason).toBe('end') // the model reads the error and goes on
  })

  it('FR-TL6: given a tool defined from a typed schema, when its execute is written, then its input has the type the schema infers and a wrong use fails type-checking', () => {
    const typed = defineTool({
      name: 'typed',
      description: 'Shows the inferred input type.',
      input: tripInput,
      effect: 'read',
      execute: (input) => {
        expectTypeOf(input).toEqualTypeOf<{ city: string; days: number }>()
        // @ts-expect-error: `city` is a string, not a number.
        const wrong: number = input.city
        return wrong
      },
    })
    expectTypeOf<Parameters<typeof typed.execute>[0]>().toEqualTypeOf<{
      city: string
      days: number
    }>()
  })
})
