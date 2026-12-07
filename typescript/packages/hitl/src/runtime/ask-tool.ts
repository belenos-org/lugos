// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The `ask` tool (ADR 0007, section 4): the model asks the user a question with an MCP form;
// the run interrupts, and a resume with the user's answer runs the tool.
import type { Elicitation, Tool } from '@lugos/core'
import { toolError } from '@lugos/core'
import { checkElicitation, parseAsk } from '../domain/elicitation.ts'

const DESCRIPTION =
  'Asks the user for information with a form and waits for the answer. `requestedSchema` is a flat object schema whose properties are each a string (optional `format`: email, uri, date or date-time), a number, an integer, a boolean, or a single- or multi-select enum. A `default` pre-fills the form the user reviews. Never ask for passwords, API keys, access tokens or payment credentials.'

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    mode: { const: 'form' },
    message: { type: 'string', description: 'What to ask, shown to the user.' },
    requestedSchema: {
      type: 'object',
      properties: {
        $schema: { type: 'string' },
        type: { const: 'object' },
        properties: { type: 'object', additionalProperties: { type: 'object' } },
        required: { type: 'array', items: { type: 'string' } },
      },
      required: ['type', 'properties'],
      additionalProperties: false,
    },
  },
  required: ['message', 'requestedSchema'],
  additionalProperties: false,
} as const

const validate: NonNullable<Tool<Elicitation>['validate']> = {
  '~standard': {
    version: 1,
    vendor: 'lugos',
    validate(input) {
      const parsed = parseAsk(input)
      return 'value' in parsed ? parsed : { issues: parsed.issues.map((message) => ({ message })) }
    },
  },
}

/**
 * A tool that asks the user a question: its input is MCP's form request `{ mode?: 'form',
 * message, requestedSchema }`, and a call always interrupts with that `elicitation`. Resumed
 * with an accepted answer, it returns MCP's `{ action: 'accept', content }`. Name `ask` by
 * default, effect `read`.
 */
export function askTool(
  options: { readonly name?: string; readonly description?: string } = {},
): Tool<Elicitation> {
  const { name = 'ask', description = DESCRIPTION } = options
  return {
    name,
    description,
    inputSchema: INPUT_SCHEMA,
    validate,
    effect: 'read',
    elicitation: ({ message, requestedSchema }) => ({ message, requestedSchema }),
    execute({ requestedSchema }, { answer }) {
      const issues =
        answer === undefined ? ['no answer'] : checkElicitation(requestedSchema, answer)
      if (issues.length > 0)
        return toolError('input_invalid', `Invalid answer: ${issues.join('; ')}`)
      return { action: 'accept', content: answer }
    },
  }
}
