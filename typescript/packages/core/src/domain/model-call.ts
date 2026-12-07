// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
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
 * The UTF-8 byte length of `JSON.stringify(request)` without its signal: the input-token upper
 * bound of a model call.
 */
export function requestByteLength(
  request: Omit<ModelRequest, 'signal'> & { readonly signal?: AbortSignal },
): number {
  const messageBytes = request.messages.reduce((sum, message) => sum + jsonByteLength(message), 0)
  return requestBytes(request, messageBytes)
}

/**
 * `requestByteLength(request)`, given the sum of the `jsonByteLength` of its messages: they are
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
