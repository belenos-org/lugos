// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A ModelRequest as a stateless Open Responses 2026-04-24 request body (ADR 0011, section 2):
// the whole history every step, `store: false`, no stored item referenced. Reasoning items come
// back from this format's own provider data (ADR 0012, section 3b).
import type { AssistantMessage, JsonValue, Message, ModelRequest, ToolChoice } from '@lugos/core'
import { isRecord } from './errors.ts'
import type { JsonObject } from './request.ts'

/** The fields an Open Responses model call sets or depends on: the caller's `body` may not. */
export const RESPONSES_RESERVED: ReadonlySet<string> = new Set([
  'model',
  'input',
  'tools',
  'tool_choice',
  'text',
  'max_output_tokens',
  'temperature',
  'stream',
  'store',
  'previous_response_id',
  'conversation',
  'background',
])

/**
 * The reasoning items of `source`'s provider data, each with the number of base items (the text
 * message, then the function calls) it follows. Data of another shape is skipped.
 */
function reasoningOf(message: AssistantMessage, source: string, hasText: boolean, calls: number) {
  return message.content.flatMap((part) => {
    if (part.type !== 'provider-data' || part.source !== source || !isRecord(part.data)) return []
    const { item, text, calls: before } = part.data
    if (!isRecord(item) || typeof item.encrypted_content !== 'string') return []
    const summary = Array.isArray(item.summary) ? item.summary : []
    const after = (text === true && hasText ? 1 : 0) + Math.min(Number(before) || 0, calls)
    const reasoning = { type: 'reasoning', summary, encrypted_content: item.encrypted_content }
    return [{ key: after + 0.5, item: reasoning }]
  })
}

/** The input items of one message, at its position: tool calls follow the assistant's text. */
function itemsOf(message: Message, source: string): JsonObject[] {
  switch (message.role) {
    case 'system':
      return [{ type: 'message', role: 'system', content: message.content }]
    case 'user':
      return [
        {
          type: 'message',
          role: 'user',
          content: message.content.map((part) => ({ type: 'input_text', text: part.text })),
        },
      ]
    case 'assistant': {
      const text = message.content.flatMap((part) =>
        part.type === 'text' && part.text !== '' ? [{ type: 'output_text', text: part.text }] : [],
      )
      const calls = message.content.flatMap((part) =>
        part.type === 'tool-call'
          ? [
              {
                type: 'function_call',
                call_id: part.callId,
                name: part.name,
                arguments: part.input,
              },
            ]
          : [],
      )
      const base = [
        ...(text.length === 0 ? [] : [{ type: 'message', role: 'assistant', content: text }]),
        ...calls,
      ]
      // Each reasoning item goes back after the base items that came before it; a stable sort.
      const reasoning = reasoningOf(message, source, text.length > 0, calls.length)
      return [...base.map((item, index) => ({ key: index + 1, item })), ...reasoning]
        .sort((a, b) => a.key - b.key)
        .map(({ item }) => item)
    }
    case 'tool':
      return message.content.map((result) => ({
        type: 'function_call_output',
        call_id: result.callId,
        output: typeof result.output === 'string' ? result.output : JSON.stringify(result.output),
      }))
  }
}

const toolChoiceOf = (choice: ToolChoice): JsonValue =>
  typeof choice === 'string' ? choice : { type: 'function', name: choice.name }

/**
 * The streamed body for `modelId`, sending back the provider data of `source` only. Options left
 * unset are omitted; `seed` has no field.
 */
export function responsesBody(modelId: string, request: ModelRequest, source: string): JsonObject {
  const { tools, responseFormat, maxOutputTokens, temperature } = request
  return {
    model: modelId,
    input: request.messages.flatMap((message) => itemsOf(message, source)),
    ...(tools.length === 0
      ? {}
      : {
          tools: tools.map((tool) => ({
            type: 'function',
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
            strict: false,
          })),
          tool_choice: toolChoiceOf(request.toolChoice),
        }),
    ...(responseFormat.type === 'json'
      ? { text: { format: { type: 'json_schema', name: 'output', schema: responseFormat.schema } } }
      : {}),
    // Sent as is, below the standard's minimum of 16 included: the budget lowers it.
    ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
    ...(temperature === undefined ? {} : { temperature }),
    stream: true,
    store: false,
  }
}
