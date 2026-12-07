// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { JsonValue } from './json.ts'
import type { ToolCall, ToolResult } from './tool-call.ts'

export type TextPart = { readonly type: 'text'; readonly text: string }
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
export type UserMessage = { readonly role: 'user'; readonly content: readonly TextPart[] }
export type AssistantMessage = {
  readonly role: 'assistant'
  readonly content: readonly (ProviderDataPart | TextPart | ToolCallPart)[]
}
export type ToolMessage = { readonly role: 'tool'; readonly content: readonly ToolResultPart[] }

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage
