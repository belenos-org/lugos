// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// How a tool's input schema becomes the JSON Schema the model sees and the validator the core
// runs: the same rule as the core's `output` (ADR 0004, section 2).
import type { JsonSchema, OutputSchema, Tool } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'

/**
 * A tool's input schema: a Standard Schema that also implements Standard JSON Schema, or a JSON
 * Schema plus a Standard Schema validator. `Input` is the validated value `execute` receives.
 */
export type ToolInputSchema<Input = unknown> = OutputSchema<Input>

/** A Standard Schema validator of `Value`, as the core's `Tool.validate`. */
export type ToolValidator<Value = unknown> = NonNullable<Tool<Value>['validate']>

/** The JSON Schema the model sees (the draft 2020-12 input form) and the input validator. */
export function readInputSchema<Input>(
  input: ToolInputSchema<Input>,
  tool: string,
): { readonly schema: JsonSchema; readonly validate: ToolValidator<Input> } {
  if (!('~standard' in input)) return { schema: input.schema, validate: input.validate }
  const props: { readonly jsonSchema?: unknown } = input['~standard']
  if (!hasInputConverter(props.jsonSchema)) {
    throw new LugosConfigError(
      `the input schema of ${tool} gives no JSON Schema: use a schema that implements Standard JSON Schema, or { schema, validate }`,
    )
  }
  let converted: unknown
  try {
    // A JSON round trip turns the converter's record into plain JSON data.
    converted = JSON.parse(
      JSON.stringify(input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })),
    )
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new LugosConfigError(`the input schema of ${tool} has no JSON Schema form: ${reason}`)
  }
  if (!isJsonSchema(converted)) {
    throw new LugosConfigError(`the JSON Schema of the input of ${tool} is not a JSON object`)
  }
  return { schema: converted, validate: input }
}

function hasInputConverter(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'input' in value &&
    typeof value.input === 'function'
  )
}

/** After a JSON round trip, any non-null, non-array object is JSON data. */
function isJsonSchema(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
