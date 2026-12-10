// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A ModelRequest as a chat-completions request body.
import type { ContentPart, JsonValue, Message, ModelRequest, ToolChoice } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'

export type JsonObject = { readonly [key: string]: JsonValue }

/**
 * The text of a user part. Until the mappings of images and files (M20 T3), a media part is
 * refused, never dropped.
 */
export function partText(part: ContentPart): string {
  if (part.type === 'text') return part.text
  throw new LugosConfigError(`this provider maps no ${part.type} part yet`)
}

/** One text part as a plain string, several as an array of text content parts. */
function userContent(parts: readonly ContentPart[]): JsonValue {
  const [only] = parts
  return parts.length === 1 && only !== undefined
    ? partText(only)
    : parts.map((part) => ({ type: 'text', text: partText(part) }))
}

function messagesOf(message: Message): JsonObject[] {
  switch (message.role) {
    case 'system':
      return [{ role: 'system', content: message.content }]
    case 'user':
      return [{ role: 'user', content: userContent(message.content) }]
    case 'assistant': {
      const text = message.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('')
      const calls = message.content.flatMap((part) =>
        part.type === 'tool-call'
          ? [
              {
                id: part.callId,
                type: 'function',
                function: { name: part.name, arguments: part.input },
              },
            ]
          : [],
      )
      const content = text === '' && calls.length > 0 ? null : text
      return [
        calls.length === 0
          ? { role: 'assistant', content }
          : { role: 'assistant', content, tool_calls: calls },
      ]
    }
    case 'tool':
      return message.content.map((result) => ({
        role: 'tool',
        tool_call_id: result.callId,
        content: typeof result.output === 'string' ? result.output : JSON.stringify(result.output),
      }))
  }
}

const toolChoiceOf = (choice: ToolChoice): JsonValue =>
  typeof choice === 'string' ? choice : { type: 'function', function: { name: choice.name } }

/** The fields a chat model call sets or depends on: the caller's `body` may not set them. */
export const CHAT_RESERVED: ReadonlySet<string> = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'n',
  'tools',
  'tool_choice',
  'response_format',
  'max_tokens',
  'max_completion_tokens',
  'temperature',
  'seed',
])

/** The request field that carries `maxOutputTokens`; endpoints differ on which one they honour. */
export type MaxTokensField = 'max_tokens' | 'max_completion_tokens'

/** The streamed chat-completions body for `modelId`. Options left unset are omitted. */
export function chatBody(
  modelId: string,
  request: ModelRequest,
  maxTokensField: MaxTokensField,
): JsonObject {
  const { tools, responseFormat, maxOutputTokens, temperature, seed } = request
  return {
    model: modelId,
    messages: request.messages.flatMap(messagesOf),
    ...(tools.length === 0
      ? {}
      : {
          tools: tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
            },
          })),
          tool_choice: toolChoiceOf(request.toolChoice),
        }),
    ...(responseFormat.type === 'json'
      ? {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'output', schema: responseFormat.schema },
          },
        }
      : {}),
    ...(maxOutputTokens === undefined ? {} : { [maxTokensField]: maxOutputTokens }),
    ...(temperature === undefined ? {} : { temperature }),
    ...(seed === undefined ? {} : { seed }),
    stream: true,
    stream_options: { include_usage: true },
  }
}
