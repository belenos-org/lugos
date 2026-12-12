// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { ApprovalRequest, Decision, HookName } from './decision.ts'
import type { SerializableError } from './errors.ts'
import type { SerializedRunState } from './run-state.ts'
import type { ToolCall, ToolResult } from './tool-call.ts'
import type { Usage } from './usage.ts'

/** Why a run finished. A failure ends with `run.error` instead. */
export type StopReason = 'end' | 'max_steps' | 'budget' | 'aborted' | 'interrupted' | 'denied'

/** The single source of truth of a run. Every variant is JSON-safe. */
export type AgentEvent =
  | {
      readonly type: 'run.started'
      readonly runId: string
      readonly agent: string
      /** The id of the run's model; the core always sets it. */
      readonly model?: string
    }
  | { readonly type: 'step.started'; readonly step: number }
  | { readonly type: 'text.delta'; readonly messageId: string; readonly delta: string }
  | { readonly type: 'object.delta'; readonly messageId: string; readonly partial: unknown }
  | { readonly type: 'tool.call'; readonly call: ToolCall }
  | { readonly type: 'tool.result'; readonly result: ToolResult }
  | {
      readonly type: 'decision'
      readonly hook: HookName
      readonly decision: Decision
      /** The approved request an `authorize` decision is about; it stays approved. */
      readonly requestId?: string
    }
  | {
      readonly type: 'interrupt'
      readonly request: ApprovalRequest
      readonly state: SerializedRunState
    }
  | { readonly type: 'usage'; readonly usage: Usage }
  | { readonly type: 'run.finished'; readonly stopReason: StopReason; readonly output?: unknown }
  | { readonly type: 'run.error'; readonly error: SerializableError }
