// SPDX-License-Identifier: CECILL-C
import type { Decision } from '../domain/decision.ts'
import type { AssistantMessage, Message } from '../domain/messages.ts'
import type { ToolCall, ToolResult } from '../domain/tool-call.ts'

/** What a hook sees of the current step. */
export type StepContext<Context = unknown> = {
  readonly runId: string
  readonly step: number
  readonly messages: readonly Message[]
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
