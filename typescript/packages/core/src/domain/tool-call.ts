// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Elicitation } from './decision.ts'
import type { JsonValue } from './json.ts'
import type { ContentPart } from './messages.ts'

/** What a tool does to the world. */
export type Effect = 'read' | 'write' | 'external'

/** One request by the model to run a tool. `input` is the JSON text the model sent, unmodified. */
export type ToolCall = {
  readonly callId: string
  readonly name: string
  readonly input: string
}

/**
 * The answer to one tool call: a value, an error, a denial or tool content. Always untrusted
 * content. For `error` and `denied`, `output` is a tool error `{ code, message }` sent back to the
 * model; for `content`, `output` is the JSON value and `content` the parts the tool returned.
 */
export type ToolResult = {
  readonly callId: string
  readonly name: string
  readonly kind: 'value' | 'error' | 'denied' | 'content'
  readonly output: JsonValue
  /** The parts of tool content: set exactly when `kind` is `content`. */
  readonly content?: readonly ContentPart[]
}

/** The code of a tool error. */
export type ToolErrorCode =
  | 'input_invalid'
  | 'output_invalid'
  | 'tool_timeout'
  | 'tool_failed'
  | 'unknown_tool'
  | 'tool_not_offered'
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

const asks: unique symbol = Symbol('lugos.toolElicitation')

/** A question a tool returns from `execute`; its private brand tells it apart from a value. */
export type ToolElicitation = {
  readonly elicitation: Elicitation
  /** Opaque state the tool gets back as `ctx.carry` when the resumed call runs again. */
  readonly carry?: JsonValue
  readonly [asks]: true
}

/** What a tool returns to ask the user; an approved resume runs the call again with the answer. */
export function toolElicitation(elicitation: Elicitation, carry?: JsonValue): ToolElicitation {
  return { elicitation, ...(carry !== undefined && { carry }), [asks]: true }
}

/** True for a value `toolElicitation` made; a plain object with the same keys is not one. */
export function isToolElicitation(value: unknown): value is ToolElicitation {
  return typeof value === 'object' && value !== null && asks in value
}

const attaches: unique symbol = Symbol('lugos.toolContent')

/** Tool content as a tool returns it: inline parts and a JSON value; its brand tells it apart. */
export type ToolContent = {
  readonly content: readonly ContentPart[]
  readonly output: JsonValue
  readonly [attaches]: true
}

/**
 * What a tool returns to give the model text, images or PDFs besides its JSON `output` (default
 * `null`). Its parts are inline only: a `url` part, a faulty part or tool content from the end tool
 * gives a `tool_failed` result.
 */
export function toolContent(
  content: readonly ContentPart[],
  output: JsonValue = null,
): ToolContent {
  return { content, output, [attaches]: true }
}

/** True for a value `toolContent` made; a plain object with the same keys is not one. */
export function isToolContent(value: unknown): value is ToolContent {
  return typeof value === 'object' && value !== null && attaches in value
}
