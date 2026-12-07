// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: get a typed object instead of text: give the agent an output schema; every request then
// asks the model for JSON, and the final answer is parsed and validated before it becomes
// `result.output`.
// Guide: packages/core/README.md, API surface, `AgentConfig.output`.

import {
  defineAgent,
  type JsonSchema,
  LugosConfigError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type OutputSchema,
  type ResponseFormat,
} from '@lugos/core'
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec'
import { describe, expect, expectTypeOf, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:scripted',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

const say = (...deltas: string[]): ModelStreamPart[] => [
  ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

type Invoice = { readonly total: number; readonly currency: string }
const isInvoice = (value: unknown): value is Invoice =>
  typeof value === 'object' &&
  value !== null &&
  'total' in value &&
  typeof value.total === 'number' &&
  'currency' in value &&
  typeof value.currency === 'string'

const invoiceSchema: JsonSchema = {
  type: 'object',
  properties: { total: { type: 'number' }, currency: { type: 'string' } },
  required: ['total', 'currency'],
}
// A Standard Schema validator, as a schema library provides one.
const validateInvoice: StandardSchemaV1<unknown, Invoice> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate: (value) =>
      isInvoice(value)
        ? { value }
        : { issues: [{ message: 'total must be a number and currency a string' }] },
  },
}

const extractor = (turns: readonly (readonly ModelStreamPart[])[]) => {
  const scripted = scriptedModel(turns)
  const output: OutputSchema<Invoice> = { schema: invoiceSchema, validate: validateInvoice }
  const agent = defineAgent({
    name: 'invoices',
    model: scripted.model,
    output,
    budget: { maxSteps: 2 },
  })
  return { agent, requests: scripted.requests }
}

describe('return structured output', () => {
  it('given an output schema, when the model answers with valid JSON, then every request asks for JSON with the schema and result.output is the typed object', async () => {
    const { agent, requests } = extractor([say('{"total": 129.5,', ' "currency": "EUR"}')])

    const result = await agent.run('Extract the invoice: total 129.50 EUR.').result

    const json: ResponseFormat = { type: 'json', schema: invoiceSchema }
    expect(requests[0]?.responseFormat).toEqual(json)
    expect(result).toMatchObject({ stopReason: 'end', output: { total: 129.5, currency: 'EUR' } })
    expectTypeOf(result.output).toEqualTypeOf<Invoice | undefined>()
  })

  it('given an answer that is not JSON, or JSON the schema refuses, when the run ends, then result.error has code output_invalid and the model is not asked again', async () => {
    for (const [text, detail] of [
      ['The total is 129.50 EUR.', 'not valid JSON'],
      ['{"total": "129.50", "currency": "EUR"}', 'total must be a number and currency a string'],
    ] as const) {
      const { agent, requests } = extractor([say(text), say('{"total": 129.5, "currency": "EUR"}')])

      const result = await agent.run('Extract the invoice.').result

      expect(result.stopReason).toBeUndefined()
      expect(result.output).toBeUndefined()
      expect(result.error).toEqual({
        name: 'LugosError',
        message: `the answer is not valid output: ${detail}`,
        code: 'output_invalid',
      })
      expect(requests).toHaveLength(1)
    }
  })

  it('given a schema library value that gives both a validator and its JSON Schema, when it is the output, then its draft-2020-12 JSON Schema is sent and the output is typed from it', async () => {
    const targets: string[] = []
    const invoice: StandardSchemaV1<unknown, Invoice> & StandardJSONSchemaV1<unknown, Invoice> = {
      '~standard': {
        version: 1,
        vendor: 'example',
        validate: validateInvoice['~standard'].validate,
        jsonSchema: {
          input: () => invoiceSchema,
          output: (options) => {
            targets.push(options.target)
            return invoiceSchema
          },
        },
      },
    }
    const { model, requests } = scriptedModel([say('{"total": 12, "currency": "USD"}')])
    const agent = defineAgent({ name: 'invoices', model, output: invoice, budget: { maxSteps: 1 } })

    const result = await agent.run('Extract.').result

    expect(targets).toEqual(['draft-2020-12'])
    expect(requests[0]?.responseFormat).toEqual({ type: 'json', schema: invoiceSchema })
    expect(result.output).toEqual({ total: 12, currency: 'USD' })
    expectTypeOf(result.output).toEqualTypeOf<Invoice | undefined>()
  })

  it('given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused', () => {
    const { model } = scriptedModel([])
    const notAnObject = {
      '~standard': {
        version: 1 as const,
        vendor: 'example',
        validate: (value: unknown) => ({ value }),
        jsonSchema: { input: () => ({}), output: () => ({ toJSON: () => true }) },
      },
    }
    expect(() =>
      defineAgent({ name: 'a', model, output: notAnObject, budget: { maxSteps: 1 } }),
    ).toThrow(LugosConfigError)
    const misuse = () =>
      // @ts-expect-error a JSON Schema alone cannot validate the answer
      defineAgent({ name: 'a', model, output: { schema: invoiceSchema }, budget: { maxSteps: 1 } })
    expect(misuse).toBeTypeOf('function')
  })
})
