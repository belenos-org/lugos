// SPDX-License-Identifier: CECILL-C
import type { ToolCall } from './tool-call.ts'

/** A point where middleware is consulted. */
export type HookName = 'beforeModel' | 'afterModel' | 'beforeTool' | 'afterTool'

/** A request for an outside answer. Resume answers it by `requestId`. */
export type ApprovalRequest = {
  readonly requestId: string
  readonly reason: string
  readonly call?: ToolCall
}

/** The answers to approval requests, by `requestId`, given when a run resumes. */
export type Approvals = { readonly [requestId: string]: 'approved' | 'denied' }

/**
 * What a hook returns. An `interrupt` asks for an outside answer; the runtime turns it into an
 * `ApprovalRequest` with an id of its own.
 */
export type Decision =
  | { readonly kind: 'proceed' }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'guide'; readonly feedback: string }
  | { readonly kind: 'interrupt'; readonly reason: string }
