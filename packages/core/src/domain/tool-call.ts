// SPDX-License-Identifier: CECILL-C
import type { JsonValue } from './json.ts'

/** One request by the model to run a tool. `input` is the JSON text the model sent, unmodified. */
export type ToolCall = {
  readonly callId: string
  readonly name: string
  readonly input: string
}

/**
 * The answer to one tool call: a value, an error or a denial. Always untrusted content.
 * For `error` and `denied`, `output` is the explanation sent back to the model.
 */
export type ToolResult = {
  readonly callId: string
  readonly name: string
  readonly kind: 'value' | 'error' | 'denied'
  readonly output: JsonValue
}
