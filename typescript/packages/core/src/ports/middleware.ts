// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { CallApproval, Decision } from '../domain/decision.ts'
import type { AssistantMessage, Message } from '../domain/messages.ts'
import type { PreparedRequest } from '../domain/model-call.ts'
import type { Effect, ToolCall, ToolResult } from '../domain/tool-call.ts'
import type { Usage } from '../domain/usage.ts'

/**
 * What a hook sees of the current step. `usage` is the run's usage so far, the sum of its `usage`
 * events, so that a `beforeModel` hook can apply the caller's own quota or price policy.
 */
export type StepContext<Context = unknown> = {
  readonly runId: string
  readonly step: number
  readonly messages: readonly Message[]
  readonly usage: Usage
  readonly context: Context
}

/** What a `prepareModel` hook sees: the step about to start, and the run's signal. */
export type PrepareContext<Context = unknown> = StepContext<Context> & {
  readonly signal: AbortSignal
}

/**
 * Hooks run in declaration order; the first non-`proceed` decision short-circuits the rest.
 * `prepareModel` makes no decision: each one rewrites the previous one's request, a view sent to
 * the model and never stored, whose system messages must be unchanged and whose tools must be the
 * agent's own (`request_invalid`).
 */
export interface Middleware<Context = unknown> {
  beforeModel?(ctx: StepContext<Context>): Decision | Promise<Decision>
  afterModel?(ctx: StepContext<Context>, reply: AssistantMessage): Decision | Promise<Decision>
  beforeTool?(ctx: StepContext<Context>, call: ToolCall): Decision | Promise<Decision>
  afterTool?(
    ctx: StepContext<Context>,
    call: ToolCall,
    result: ToolResult,
  ): Decision | Promise<Decision>
  prepareModel?(
    ctx: PrepareContext<Context>,
    request: PreparedRequest,
  ): PreparedRequest | Promise<PreparedRequest>
}

/** The start of a tool call that an approval allows, with the input it would run with. */
export type AuthorizeRequest = {
  readonly runId: string
  readonly callId: string
  readonly name: string
  readonly input: unknown
  readonly effect: Effect
  readonly idempotencyKey: string
  readonly approval: CallApproval
}

/**
 * Says whether an approved tool call may start now. `proceed` starts it; `deny` gives the model a
 * denial, or `tool_outcome_unknown` when the call may have run. Anything else, a throw and the end
 * of the time limit hold the call: the run stops with the same request, and its stored answer
 * serves the next resume. `signal` fires at the time limit or when the run is aborted. Typed as a
 * method, like the hooks, so that the shell takes an agent of any context.
 */
export type Authorize<Context = unknown> = {
  check(
    request: AuthorizeRequest,
    ctx: { readonly context: Context; readonly signal: AbortSignal },
  ):
    | Extract<Decision, { readonly kind: 'proceed' | 'deny' }>
    | Promise<Extract<Decision, { readonly kind: 'proceed' | 'deny' }>>
}['check']
