// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A ModelRequest as a Messages API request body, version 2026-10-21 (ADR 0012, section 3): the
// system messages joined into `system`, tool results as `tool_result` blocks in a user message,
// thinking blocks sent back from this format's own provider data. No `temperature`, which this
// version refuses, and no `seed`, which it has no field for.
import type { ContentPart, JsonValue, Message, ModelRequest, ToolChoice } from '@lugos/core'
import { withProviderData } from './placement.ts'
import { type JsonObject, outputText } from './request.ts'

/** The API version this mapping speaks, sent as `anthropic-version`. */
export const MESSAGES_VERSION = '2026-10-21'

/** The fields a Messages model call sets or depends on: the caller's `body` may not set them. */
export const MESSAGES_RESERVED: ReadonlySet<string> = new Set([
  'model',
  'system',
  'messages',
  'tools',
  'tool_choice',
  'output_config.format',
  'max_tokens',
  'stream',
  'temperature',
  'top_p',
  'top_k',
])

/** A tool call's input as an object: its JSON text parsed, or `{}` when that is no object. */
function inputOf(text: string): JsonValue {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as JsonValue)
      : {}
  } catch {
    return {}
  }
}

/** A thinking or redacted thinking block, sent back exactly as it came; other shapes skipped. */
const thinkingOf = (item: Readonly<Record<string, unknown>>) =>
  item.type === 'thinking' || item.type === 'redacted_thinking' ? (item as JsonObject) : undefined

/** A user or tool content part as a block: an image, or a PDF as a document titled by its name. */
function block(part: ContentPart): JsonObject {
  if (part.type === 'text') return { type: 'text', text: part.text }
  const source =
    'data' in part
      ? { type: 'base64', media_type: part.mediaType, data: part.data }
      : { type: 'url', url: part.url }
  if (part.type === 'image') return { type: 'image', source }
  return { type: 'document', source, ...(part.filename !== undefined && { title: part.filename }) }
}

function messagesOf(message: Message, source: string): JsonObject[] {
  switch (message.role) {
    case 'system':
      return []
    case 'user':
      return [{ role: 'user', content: message.content.map(block) }]
    case 'assistant': {
      const text = message.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('')
      const calls = message.content.flatMap((part) =>
        part.type === 'tool-call'
          ? [{ type: 'tool_use', id: part.callId, name: part.name, input: inputOf(part.input) }]
          : [],
      )
      const said = text === '' ? [] : [{ type: 'text', text }]
      const content = withProviderData<JsonObject>(
        message,
        source,
        { text: said, calls },
        thinkingOf,
      )
      return content.length === 0 ? [] : [{ role: 'assistant', content }]
    }
    case 'tool':
      return [
        {
          role: 'user',
          content: message.content.map((result) => ({
            type: 'tool_result',
            tool_use_id: result.callId,
            // Tool content: the output's text first, then one block per part.
            content:
              result.content === undefined
                ? outputText(result)
                : [{ type: 'text', text: outputText(result) }, ...result.content.map(block)],
            ...(result.kind === 'error' && { is_error: true }),
          })),
        },
      ]
  }
}

const toolChoiceOf = (choice: ToolChoice): JsonValue =>
  typeof choice !== 'string'
    ? { type: 'tool', name: choice.name }
    : { type: choice === 'required' ? 'any' : choice }

/**
 * The streamed body for `modelId`, sending back the provider data of `source` only. `max_tokens`
 * is `maxTokens`, or the request's `maxOutputTokens` when smaller.
 */
export function messagesBody(
  modelId: string,
  request: ModelRequest,
  source: string,
  maxTokens: number,
): JsonObject {
  const { tools, responseFormat, maxOutputTokens } = request
  const system = request.messages.flatMap((message) =>
    message.role === 'system' ? [{ type: 'text', text: message.content }] : [],
  )
  return {
    model: modelId,
    ...(system.length === 0 ? {} : { system }),
    messages: request.messages.flatMap((message) => messagesOf(message, source)),
    ...(tools.length === 0
      ? {}
      : {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.inputSchema,
          })),
          tool_choice: toolChoiceOf(request.toolChoice),
        }),
    ...(responseFormat.type === 'json'
      ? { output_config: { format: { type: 'json_schema', schema: responseFormat.schema } } }
      : {}),
    max_tokens: Math.min(maxTokens, maxOutputTokens ?? maxTokens),
    stream: true,
  }
}
