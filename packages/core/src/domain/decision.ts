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

/** What a hook returns. */
export type Decision =
  | { readonly kind: 'proceed' }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'guide'; readonly feedback: string }
  | { readonly kind: 'interrupt'; readonly request: ApprovalRequest }
