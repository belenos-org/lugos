// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { JsonValue } from './json.ts'

/** What a tool does to the world. */
export type Effect = 'read' | 'write' | 'external'

/** One request by the model to run a tool. `input` is the JSON text the model sent, unmodified. */
export type ToolCall = {
  readonly callId: string
  readonly name: string
  readonly input: string
}

/**
 * The answer to one tool call: a value, an error or a denial. Always untrusted content.
 * For `error` and `denied`, `output` is a tool error `{ code, message }` sent back to the model.
 */
export type ToolResult = {
  readonly callId: string
  readonly name: string
  readonly kind: 'value' | 'error' | 'denied'
  readonly output: JsonValue
}

/** The code of a tool error. */
export type ToolErrorCode =
  | 'input_invalid'
  | 'output_invalid'
  | 'tool_timeout'
  | 'tool_failed'
  | 'unknown_tool'
  | 'denied'
  | 'tool_outcome_unknown'

const brand: unique symbol = Symbol('lugos.toolError')

/** A coded error, as a tool returns it; its private brand tells it apart from a value. */
export type ToolError = {
  readonly code: ToolErrorCode
  readonly message: string
  readonly [brand]: true
}

/** What a tool returns to produce a coded error result `{ code, message }` without throwing. */
export function toolError(code: ToolErrorCode, message: string): ToolError {
  return { code, message, [brand]: true }
}

/** True for a value `toolError` made; a plain `{ code, message }` object is not one. */
export function isToolError(value: unknown): value is ToolError {
  return typeof value === 'object' && value !== null && brand in value
}
