// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { MEDIA_TOKENS } from './budget.ts'
import type { JsonSchema } from './json.ts'
import type { Message, ProviderDataPart } from './messages.ts'
import type { ReportedUsage } from './usage.ts'

/** A tool as the model sees it. */
export type ToolSpec = {
  readonly name: string
  readonly description: string
  readonly inputSchema: JsonSchema
}

export type ToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { readonly type: 'tool'; readonly name: string }

export type ResponseFormat =
  | { readonly type: 'text' }
  | { readonly type: 'json'; readonly schema: JsonSchema }

/** What one model call sends to a `ModelPort`. */
export type ModelRequest = {
  readonly messages: readonly Message[]
  readonly tools: readonly ToolSpec[]
  readonly toolChoice: ToolChoice
  readonly responseFormat: ResponseFormat
  readonly maxOutputTokens?: number
  readonly temperature?: number
  readonly seed?: number
  readonly signal: AbortSignal
}

/** The part of a model request that a `prepareModel` hook may rewrite. */
export type PreparedRequest = Pick<ModelRequest, 'messages' | 'tools'>

export type FinishReason = {
  readonly unified:
    | 'stop'
    | 'length'
    | 'content-filter'
    | 'tool-calls'
    | 'error'
    | 'interrupted'
    | 'other'
  readonly raw?: string
}

/** One part of a model stream. A completed stream ends with exactly one `finish` or `error`. */
export type ModelStreamPart =
  | ProviderDataPart
  | { readonly type: 'text-delta'; readonly delta: string }
  | {
      readonly type: 'tool-call'
      readonly callId: string
      readonly name: string
      readonly input: string
    }
  | { readonly type: 'finish'; readonly finishReason: FinishReason; readonly usage?: ReportedUsage }
  | { readonly type: 'error'; readonly error: unknown; readonly requestSent?: boolean }

/**
 * The input-token bound of a model call, counting bytes and media parts: the UTF-8 byte length of
 * `JSON.stringify(request)` without its signal, where each image or file part counts `mediaTokens`
 * (default `MEDIA_TOKENS`) instead of its base64 `data`; a URL part's own bytes still count. Text
 * stays bytes, conservative for byte-level tokenizers; a media part's count is an estimate.
 */
export function requestByteLength(
  request: Omit<ModelRequest, 'signal'> & { readonly signal?: AbortSignal },
): number
/** With `mediaTokens`, what each media part counts; the one-argument form fits `requests.map`. */
export function requestByteLength(
  request: Omit<ModelRequest, 'signal'> & { readonly signal?: AbortSignal },
  options: { readonly mediaTokens?: number },
): number
export function requestByteLength(
  request: Omit<ModelRequest, 'signal'> & { readonly signal?: AbortSignal },
  options: { readonly mediaTokens?: number } = {},
): number {
  const { mediaTokens = MEDIA_TOKENS } = options
  const messageBytes = request.messages.reduce((sum, m) => sum + messageLength(m, mediaTokens), 0)
  return requestBytes(request, messageBytes)
}

/**
 * `requestByteLength(request)`, given the sum of the `messageLength` of its messages: they are
 * not serialized again, so the work does not grow with the transcript.
 */
export function requestBytes(
  request: Omit<ModelRequest, 'signal'> & { readonly signal?: AbortSignal },
  messageBytes: number,
): number {
  const rest = { ...request, messages: [] }
  const text = JSON.stringify(rest, function (this: unknown, key: string, value: unknown) {
    return this === rest && key === 'signal' ? undefined : value
  })
  const separators = Math.max(0, request.messages.length - 1)
  return new TextEncoder().encode(text).length + messageBytes + separators
}

/** The UTF-8 byte length of `JSON.stringify(value)`. */
export function jsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

/**
 * A message's share of the input bound: its JSON byte length with the `data` of each media part
 * left out, plus `mediaTokens` for each media part of a user message or of tool content.
 */
export function messageLength(message: Message, mediaTokens: number): number {
  const parts = !Array.isArray(message.content)
    ? []
    : message.role === 'user'
      ? message.content
      : message.role === 'tool'
        ? message.content.flatMap((result) => result.content ?? [])
        : []
  const media: unknown[] = parts.filter((part) => part?.type === 'image' || part?.type === 'file')
  if (media.length === 0) return jsonByteLength(message)
  const text = JSON.stringify(message, function (this: unknown, key: string, value: unknown) {
    return key === 'data' && media.includes(this) ? undefined : value
  })
  return new TextEncoder().encode(text).length + media.length * mediaTokens
}
