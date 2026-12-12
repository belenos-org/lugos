// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { JsonSchema, JsonValue } from './json.ts'
import type { Effect, ToolCall } from './tool-call.ts'

/** A point where the caller decides: a middleware hook, or the agent's `authorize`. */
export type HookName = 'beforeModel' | 'afterModel' | 'beforeTool' | 'afterTool' | 'authorize'

/**
 * A party, as a reference that only its issuer resolves: a SPIFFE ID, an OAuth `sub`, an employee
 * number. Never a token: it is logged and audited in clear.
 */
export type PartyRef = {
  readonly kind: 'user' | 'agent' | 'service'
  readonly issuer?: string
  readonly subject: string
}

/** The agent that acts, and the user it acts for; given when a run starts. */
export type RunParties = { readonly agent: PartyRef; readonly user?: PartyRef }

/**
 * The reference of the grant, decision or transaction behind an approval; never the grant itself.
 * `validUntil` is in milliseconds. Whoever resumes the run checks it on its own clock (see
 * `lapsed`), and the agent on its clock just before the start.
 */
export type AuthorizationRef = {
  readonly type: string
  readonly reference: string
  readonly validUntil?: number
}

/** The approval that allows a tool call to start, as `authorize` and the tool see it. */
export type CallApproval = {
  readonly requestId: string
  readonly approver?: PartyRef
  readonly authorization?: AuthorizationRef
  /** The run's parties, when its save port has them. */
  readonly parties?: RunParties
}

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
  /**
   * Set when a `write` or `external` tool returned this form while it ran, with no `carry`, which
   * says as much: the call had begun, so a start refused later gives `tool_outcome_unknown`, never
   * `denied`.
   */
  readonly began?: true
  /**
   * How many times the approved call was held, because `authorize` gave no decision or because the
   * authorization lapsed before the start: the request is already answered, and waits for the next
   * resume, not for a human.
   */
  readonly held?: number
}

/**
 * A human's answer to an approval request: approved, possibly with an edited `input` for the
 * tool call, or denied, possibly with a `reason` sent back to the model. An elicitation is
 * approved with its `content` and no `input`, or denied with MCP's `action`; other requests
 * take neither. `approver` says who answered. `lapsed` says that `authorization` is no longer
 * valid: nothing starts, and a new request asks again.
 */
export type ApprovalAnswer = { readonly approver?: PartyRef } & (
  | {
      readonly answer: 'approved'
      readonly input?: JsonValue
      readonly content?: JsonValue
      readonly authorization?: AuthorizationRef
      readonly lapsed?: true
    }
  | { readonly answer: 'denied'; readonly reason?: string; readonly action?: 'decline' | 'cancel' }
)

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
