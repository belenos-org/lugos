// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Redaction (ADR 0016, section 9): the caller's function applied to the untrusted texts of a
// model request, string leaf by string leaf. System messages, provider data and tool specs are
// never touched.
import type { ContentPart, JsonValue, Message, Middleware } from '@lugos/core'

/** Where a text comes from: a user message, an assistant message, a tool call or a tool result. */
export type RedactWhere = 'user' | 'assistant' | 'tool.arguments' | 'tool.result'

/** The caller's redaction: `text` with what must not leave the process replaced. Synchronous. */
export type Redact = (text: string, where: RedactWhere) => string

/** Each string leaf of `value` redacted; object keys, numbers, booleans and null kept. */
function walk(value: JsonValue, redact: Redact, where: RedactWhere): JsonValue {
  if (typeof value === 'string') return redact(value, where)
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map((item) => walk(item, redact, where))
  const entries = Object.entries(value).map(([key, item]) => [key, walk(item, redact, where)])
  return Object.fromEntries(entries)
}

/** A tool call's input parsed, walked and serialized again; one text when it is not JSON. */
function arguments_(input: string, redact: Redact): string {
  let value: JsonValue
  try {
    value = JSON.parse(input)
  } catch {
    return redact(input, 'tool.arguments')
  }
  return JSON.stringify(walk(value, redact, 'tool.arguments'))
}

/**
 * `messages` with each user, assistant, tool-call and tool-result text redacted, the text parts of
 * tool content as tool results; media parts are kept as they are.
 */
export function redactMessages(messages: readonly Message[], redact: Redact): Message[] {
  // A media part cannot be scrubbed: it passes unchanged (ADR 0025 §7).
  const parts = (content: readonly ContentPart[], where: RedactWhere) =>
    content.map((part) =>
      part.type === 'text' ? { ...part, text: redact(part.text, where) } : part,
    )
  return messages.map((message): Message => {
    if (message.role === 'system') return message
    if (message.role === 'user') return { role: 'user', content: parts(message.content, 'user') }
    if (message.role === 'tool') {
      const content = message.content.map((part) => ({
        ...part,
        output: walk(part.output, redact, 'tool.result'),
        ...(part.content && { content: parts(part.content, 'tool.result') }),
      }))
      return { role: 'tool', content }
    }
    const content = message.content.map((part) => {
      if (part.type === 'text') return { ...part, text: redact(part.text, 'assistant') }
      if (part.type === 'tool-call') return { ...part, input: arguments_(part.input, redact) }
      return part
    })
    return { role: 'assistant', content }
  })
}

/** A middleware whose `prepareModel` redacts the messages of each model request. Put it last. */
export function redaction(redact: Redact): Middleware {
  return {
    prepareModel: (_ctx, request) => ({
      ...request,
      messages: redactMessages(request.messages, redact),
    }),
  }
}
