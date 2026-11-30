// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { JsonValue } from './json.ts'
import type { Effect, ToolCall } from './tool-call.ts'

/** A point where middleware is consulted. */
export type HookName = 'beforeModel' | 'afterModel' | 'beforeTool' | 'afterTool'

/**
 * A request for an outside answer. Resume answers it by `requestId`. A request about a tool call
 * carries the tool's `effect`.
 */
export type ApprovalRequest = {
  readonly requestId: string
  readonly reason: string
  readonly call?: ToolCall
  readonly effect?: Effect
}

/**
 * A human's answer to an approval request: approved, possibly with an edited `input` for the
 * tool call, or denied, possibly with a `reason` sent back to the model.
 */
export type ApprovalAnswer =
  | { readonly answer: 'approved'; readonly input?: JsonValue }
  | { readonly answer: 'denied'; readonly reason?: string }

/** The answers to approval requests, by `requestId`, given when a run resumes. */
export type Approvals = { readonly [requestId: string]: ApprovalAnswer }

/**
 * What a hook returns. An `interrupt` asks for an outside answer; the runtime turns it into an
 * `ApprovalRequest` with an id of its own.
 */
export type Decision =
  | { readonly kind: 'proceed' }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'guide'; readonly feedback: string }
  | { readonly kind: 'interrupt'; readonly reason: string }
