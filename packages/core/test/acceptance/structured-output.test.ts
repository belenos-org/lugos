// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelStreamPart } from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import { schema, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'

type Answer = { readonly answer: number }
const answerSchema = {
  type: 'object',
  properties: { answer: { type: 'number' } },
  required: ['answer'],
}
const isAnswer = (value: unknown): Answer | undefined =>
  typeof value === 'object' &&
  value !== null &&
  'answer' in value &&
  typeof value.answer === 'number'
    ? { answer: value.answer }
    : undefined

/** An agent whose `output` is a JSON Schema plus a Standard Schema validator. */
function answering(turns: readonly (readonly ModelStreamPart[])[]) {
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'oracle',
    model,
    output: { schema: answerSchema, validate: schema(isAnswer, 'answer must be a number') },
    budget: { maxSteps: 2 },
    ids: sequentialIds(),
  })
  return { model, run: agent.run('What is the answer?') }
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

describe('structured output', () => {
  it("FR-S1: given an agent with an output schema, when the run ends, then the request carries responseFormat: json with the schema. A valid answer gives a typed result.output; an invalid one gives run.error with code: 'output_invalid'", async () => {
    const valid = answering([textTurn(['{"answer":', ' 42}'])])
    const result = await valid.run.result
    expect(valid.model.requests[0]?.responseFormat).toEqual({ type: 'json', schema: answerSchema })
    expect(result).toMatchObject({ stopReason: 'end', output: { answer: 42 } })
    const typed: Answer | undefined = result.output
    expect(typed?.answer).toBe(42)

    for (const [text, reason] of [
      ['The answer is 42.', 'not valid JSON'],
      ['{"answer":"42"}', 'answer must be a number'],
    ] as const) {
      const invalid = answering([textTurn([text]), textTurn(['{"answer":42}'])])
      const events = await collect(invalid.run)
      const ends = events.filter(
        (event) => event.type === 'run.finished' || event.type === 'run.error',
      )
      expect(ends).toEqual([events.at(-1)])
      expect(events.at(-1)).toMatchObject({
        type: 'run.error',
        error: { name: 'LugosError', code: 'output_invalid' },
      })
      expect(events.at(-1)?.type === 'run.error' && events.at(-1)).toMatchObject({
        error: { message: expect.stringContaining(reason) },
      })
      expect((await invalid.run.result).error?.code).toBe('output_invalid')
      expect(invalid.model.requests).toHaveLength(1)
    }
  })

  it('takes the JSON Schema of a Standard JSON Schema and types the output from it', async () => {
    const targets: string[] = []
    const output = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: (value: unknown) => {
          const answer = isAnswer(value)
          return answer ? { value: answer } : { issues: [{ message: 'not an answer' }] }
        },
        jsonSchema: {
          input: () => answerSchema,
          output: (options: { readonly target: string }) => {
            targets.push(options.target)
            return answerSchema
          },
        },
      },
    }
    const model = scriptedModel([textTurn(['{"answer":7}'])])
    const agent = defineAgent({ name: 'oracle', model, output, budget: { maxSteps: 1 } })
    const result = await agent.run('Seven?').result
    expect(targets).toEqual(['draft-2020-12'])
    expect(model.requests[0]?.responseFormat).toEqual({ type: 'json', schema: answerSchema })
    const typed: Answer | undefined = result.output
    expect(typed).toEqual({ answer: 7 })
  })

  it('rejects a Standard JSON Schema whose JSON form is not an object', () => {
    const output = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: (value: unknown) => ({ value }),
        jsonSchema: {
          input: () => ({}),
          output: () => ({ toJSON: () => true }),
        },
      },
    }
    const model = scriptedModel([])
    expect(() => defineAgent({ name: 'a', model, output, budget: { maxSteps: 1 } })).toThrow(
      LugosConfigError,
    )
  })

  it('types the output of a text agent as a string and rejects an output without a validator', async () => {
    const model = scriptedModel([textTurn(['Hi'])])
    const result = await defineAgent({ name: 'a', model, budget: { maxSteps: 1 } }).run('x').result
    const text: string | undefined = result.output
    expect(text).toBe('Hi')
    // @ts-expect-error a structured output is not text
    const wrong: string | undefined = (await answering([textTurn(['{"answer":1}'])]).run.result)
      .output
    expect(wrong).toEqual({ answer: 1 })
    const misuse = () =>
      // @ts-expect-error a JSON Schema needs a validator
      defineAgent({ name: 'a', model, output: { schema: {} }, budget: { maxSteps: 1 } })
    expect(misuse).toBeTypeOf('function')
  })
})
