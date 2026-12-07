// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Decision } from '../domain/decision.ts'
import type { AssistantMessage, Message } from '../domain/messages.ts'
import type { PreparedRequest } from '../domain/model-call.ts'
import type { ToolCall, ToolResult } from '../domain/tool-call.ts'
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
