// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A ModelRequest as a chat-completions request body.
import type {
  ContentPart,
  FilePart,
  ImagePart,
  JsonValue,
  Message,
  ModelRequest,
  ToolChoice,
  ToolResult,
} from '@lugos/core'
import { ProviderError } from './errors.ts'

export type JsonObject = { readonly [key: string]: JsonValue }

/** A media part's address: its URL, or its bytes as a data URL (ADR 0025, A3). */
export const addressOf = (part: ImagePart | FilePart): string =>
  'data' in part ? `data:${part.mediaType};base64,${part.data}` : part.url

/** A tool result's output as text: a string as it is, any other value as JSON. */
export const outputText = (result: ToolResult): string =>
  typeof result.output === 'string' ? result.output : JSON.stringify(result.output)

/**
 * What this wire format cannot carry, refused before any request is sent (ADR 0025, section 4):
 * the stream yields it as an `error` part with `requestSent: false`, so it is not charged.
 */
const unsupported = (what: string): ProviderError =>
  new ProviderError({
    code: 'mapping_unsupported',
    status: 0,
    message: `Chat Completions cannot carry ${what}`,
  })

/** A user part as a chat content part; a file by URL has no form in this format. */
function chatPart(part: ContentPart): JsonObject {
  if (part.type === 'text') return { type: 'text', text: part.text }
  if (part.type === 'image') return { type: 'image_url', image_url: { url: addressOf(part) } }
  if (!('data' in part)) throw unsupported('a file part by URL')
  const named = part.filename === undefined ? {} : { filename: part.filename }
  return { type: 'file', file: { ...named, file_data: addressOf(part) } }
}

/** One text part as a plain string, any other list as an array of content parts. */
function userContent(parts: readonly ContentPart[]): JsonValue {
  const [only] = parts
  return parts.length === 1 && only?.type === 'text' ? only.text : parts.map(chatPart)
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
      return message.content.map((result) => {
        if (result.kind === 'content')
          throw unsupported('tool content: a tool message holds text only')
        return { role: 'tool', tool_call_id: result.callId, content: outputText(result) }
      })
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
