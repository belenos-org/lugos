// SPDX-License-Identifier: CECILL-C
import type { Budget } from './budget.ts'
import type { ApprovalRequest } from './decision.ts'
import type { Message } from './messages.ts'
import type { ToolSpec } from './model-call.ts'
import type { Money, Price } from './money.ts'
import type { ToolCall, ToolResult } from './tool-call.ts'
import type { ReportedUsage, Usage } from './usage.ts'
import { zeroUsage } from './usage.ts'

/** The versioned, JSON-safe projection of an interrupted run, from which it resumes. */
export type SerializedRunState = {
  readonly version: 1
  readonly runId: string
  readonly agent: string
  readonly messages: readonly Message[]
  readonly step: number
  readonly usage: Usage
  readonly cost?: Money
  readonly pendingToolCalls: readonly ToolCall[]
  readonly toolResults: readonly ToolResult[]
  readonly approvals: readonly ApprovalRequest[]
}

/** The model reply being streamed in the current step. */
export type Reply = {
  readonly text: string
  readonly toolCalls: readonly ToolCall[]
  readonly usage?: ReportedUsage
}

/** The state of the pure loop state machine. Plain data, so that a run can be serialized. */
export type RunState = {
  readonly status: 'ready' | 'model' | 'tools' | 'finished'
  readonly runId: string
  readonly agent: string
  readonly startedAt: number
  readonly messages: readonly Message[]
  readonly step: number
  readonly usage: Usage
  readonly cost?: Money
  readonly reply: Reply
  readonly budget: Budget
  readonly price?: Price
  /** The usage charged for the current model call when the provider reports none. */
  readonly worstCase: Usage
  readonly tools: readonly ToolSpec[]
  /** The current batch, in call order; a result stays `null` until its tool call settles. */
  readonly batch: readonly ToolCall[]
  readonly results: readonly (ToolResult | null)[]
  /** How many leading results of the batch were emitted as `tool.result`. */
  readonly emitted: number
}

const emptyReply: Reply = { text: '', toolCalls: [] }

/** The state before `start`: the agent's name, the run's first messages, budget, price, tools. */
export function initialRunState(
  agent: string,
  messages: readonly Message[],
  setup: { readonly budget: Budget; readonly price?: Price; readonly tools: readonly ToolSpec[] },
): RunState {
  return {
    status: 'ready',
    runId: '',
    agent,
    startedAt: 0,
    messages,
    step: 0,
    usage: zeroUsage,
    reply: emptyReply,
    worstCase: zeroUsage,
    ...setup,
    batch: [],
    results: [],
    emitted: 0,
  }
}
