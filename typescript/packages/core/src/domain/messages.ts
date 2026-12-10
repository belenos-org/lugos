// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { JsonValue } from './json.ts'
import type { ToolCall, ToolResult } from './tool-call.ts'

export type TextPart = { readonly type: 'text'; readonly text: string }
/**
 * An image, inline as padded base64 `data` or by an absolute `https:` `url` that the provider
 * fetches; lugos never fetches it. Untrusted content, like every user and tool part. A media part
 * has no `text`: reading it on a content part gives `undefined`, as code written for text-only
 * user messages expects.
 */
export type ImagePart = {
  readonly type: 'image'
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  readonly text?: never
} & ({ readonly data: string } | { readonly url: string })
/** A PDF, inline or by URL as an image part is, with an optional `filename`. */
export type FilePart = {
  readonly type: 'file'
  readonly mediaType: 'application/pdf'
  readonly filename?: string
  readonly text?: never
} & ({ readonly data: string } | { readonly url: string })
/** A part of a user message or of tool content: text, or a media part (an image or a file). */
export type ContentPart = TextPart | ImagePart | FilePart
/** What a run starts from: a text, or the parts of its user message. */
export type RunInput = string | readonly ContentPart[]
export type ToolCallPart = { readonly type: 'tool-call' } & ToolCall
export type ToolResultPart = { readonly type: 'tool-result' } & ToolResult
/** State a model returned for its next model call, from the adapter `source`; never read here. */
export type ProviderDataPart = {
  readonly type: 'provider-data'
  readonly source: string
  readonly data: JsonValue
}

/** Trusted instructions. Untrusted content never goes here. */
export type SystemMessage = { readonly role: 'system'; readonly content: string }
export type UserMessage = { readonly role: 'user'; readonly content: readonly ContentPart[] }
export type AssistantMessage = {
  readonly role: 'assistant'
  readonly content: readonly (ProviderDataPart | TextPart | ToolCallPart)[]
}
export type ToolMessage = { readonly role: 'tool'; readonly content: readonly ToolResultPart[] }

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage
