// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { JsonSchema, JsonValue } from './json.ts'
import type { Effect, ToolCall } from './tool-call.ts'

/** A point where middleware is consulted. */
export type HookName = 'beforeModel' | 'afterModel' | 'beforeTool' | 'afterTool'

/** What a tool asks the user, with MCP's field names; lugos does not read `requestedSchema`. */
export type Elicitation = { readonly message: string; readonly requestedSchema: JsonSchema }

/**
 * A request for an outside answer. Resume answers it by `requestId`. A request about a tool call
 * carries the tool's `effect`; an `elicitation` asks the user a question instead of an approval.
 */
export type ApprovalRequest = {
  readonly requestId: string
  readonly reason: string
  readonly call?: ToolCall
  readonly effect?: Effect
  readonly elicitation?: Elicitation
  /** A returned ask's opaque state, passed back as `ctx.carry`; server state, never for a client. */
  readonly carry?: JsonValue
  /** Set when the call may have run: approving it runs it again with the same idempotency key. */
  readonly outcomeUnknown?: { readonly key: string }
}

/**
 * A human's answer to an approval request: approved, possibly with an edited `input` for the
 * tool call, or denied, possibly with a `reason` sent back to the model. An elicitation is
 * approved with its `content` and no `input`, or denied with MCP's `action`; other requests
 * take neither.
 */
export type ApprovalAnswer =
  | { readonly answer: 'approved'; readonly input?: JsonValue; readonly content?: JsonValue }
  | { readonly answer: 'denied'; readonly reason?: string; readonly action?: 'decline' | 'cancel' }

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
