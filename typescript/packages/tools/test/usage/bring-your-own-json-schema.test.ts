// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: define a tool from a JSON Schema you already have, with any Standard Schema validator,
// for instance when your schema library has no JSON Schema form.
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import type { ToolInputSchema, ToolValidator } from '@lugos/tools'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'

type Loan = { readonly isbn: string }

// A Standard Schema validator written by hand: no schema library is needed.
const isLoan: ToolValidator<Loan> = {
  '~standard': {
    version: 1,
    vendor: 'library',
    validate: (value) =>
      typeof value === 'object' &&
      value !== null &&
      'isbn' in value &&
      typeof value.isbn === 'string'
        ? { value: { isbn: value.isbn } }
        : { issues: [{ message: 'isbn must be a string' }] },
  },
}
// The JSON Schema the model sees, given as is, next to the validator that checks the input.
const loanInput: ToolInputSchema<Loan> = {
  schema: { type: 'object', properties: { isbn: { type: 'string' } }, required: ['isbn'] },
  validate: isLoan,
}

describe('bring your own JSON Schema', () => {
  it('given a tool defined from { schema, validate }, when the model calls it with valid then invalid input, then the model sees the schema unchanged, execute receives the validated input, and the invalid tool call is input_invalid', async () => {
    const lent: string[] = []
    const lend = defineTool({
      name: 'lend_book',
      description: 'Lend a book.',
      input: loanInput,
      effect: 'write',
      execute: ({ isbn }) => {
        lent.push(isbn)
        return 'lent'
      },
    })
    const call = (callId: string, input: string) => [
      { type: 'tool-call' as const, callId, name: 'lend_book', input },
      { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
    ]
    const model = fakeModel([
      call('call-1', '{"isbn":"978-2-07-036822-8"}'),
      call('call-2', '{"isbn":42}'),
      [{ type: 'finish', finishReason: { unified: 'stop' } }],
    ])
    const agent = defineAgent({ name: 'desk', model, tools: [lend], budget: { maxSteps: 4 } })

    const results = []
    for await (const event of agent.run('Lend two books.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }

    expect(model.requests[0]?.tools?.[0]?.inputSchema).toEqual(loanInput.schema)
    expect(lent).toEqual(['978-2-07-036822-8'])
    expect(results).toMatchObject([
      { kind: 'value', output: 'lent' },
      { kind: 'error', output: { code: 'input_invalid' } },
    ])
  })

  it('FR-TL5: given a Standard Schema validator with no JSON Schema form, when it is passed alone as input, then defineTool throws LugosConfigError and the type checker refuses it too', () => {
    const define = () =>
      defineTool({
        name: 'lend_book',
        description: 'Lend a book.',
        // @ts-expect-error: a validator alone gives the model no JSON Schema; pass { schema, validate }.
        input: isLoan,
        effect: 'write',
        execute: () => 'lent',
      })

    expect(define).toThrow(LugosConfigError)
  })
})
