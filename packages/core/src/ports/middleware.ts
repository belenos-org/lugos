// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Decision } from '../domain/decision.ts'
import type { AssistantMessage, Message } from '../domain/messages.ts'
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

/** Hooks run in declaration order; the first non-`proceed` decision short-circuits the rest. */
export interface Middleware<Context = unknown> {
  beforeModel?(ctx: StepContext<Context>): Decision | Promise<Decision>
  afterModel?(ctx: StepContext<Context>, reply: AssistantMessage): Decision | Promise<Decision>
  beforeTool?(ctx: StepContext<Context>, call: ToolCall): Decision | Promise<Decision>
  afterTool?(
    ctx: StepContext<Context>,
    call: ToolCall,
    result: ToolResult,
  ): Decision | Promise<Decision>
}
