// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

import type { AuthorizationRef, Elicitation, PartyRef } from '../domain/decision.ts'
import type { JsonValue } from '../domain/json.ts'
import type { SerializedRunState } from '../domain/run-state.ts'
import type { Effect } from '../domain/tool-call.ts'

/** `pending` moves to exactly one terminal status, which never changes. */
export type ApprovalStatus = 'pending' | 'approved' | 'edited' | 'denied' | 'expired'

/**
 * One approval request and its answer: the audit trail. Times are milliseconds from `Clock`.
 * The tool call fields are absent for a middleware interrupt, which has no tool call.
 */
export type ApprovalRecord = {
  readonly requestId: string
  readonly runId: string
  readonly callId?: string
  readonly toolName?: string
  readonly input?: JsonValue
  readonly effect?: Effect
  readonly assignees: readonly string[]
  readonly createdAt: number
  readonly expiresAt: number
  readonly status: ApprovalStatus
  readonly answeredBy?: string
  readonly answeredAt?: number
  /** Who answered, as a reference, and the reference of the grant behind an approval. */
  readonly approver?: PartyRef
  readonly authorization?: AuthorizationRef
  /** The answer's reason; `requestReason` is the request's own. */
  readonly reason?: string
  readonly requestReason?: string
  readonly editedInput?: JsonValue
  /** The question of an elicitation request, and its answer: MCP's `content` and `action`. */
  readonly elicitation?: Elicitation
  readonly content?: JsonValue
  readonly action?: 'accept' | 'decline' | 'cancel'
  /** The idempotency key of a tool call that may have run, whose retry this request decides. */
  readonly outcomeUnknown?: { readonly key: string }
  /** Incremented by the store on each accepted answer. */
  readonly version: number
}

/** The answer fields an `answer` writes. */
export type ApprovalUpdate = Pick<ApprovalRecord, 'status'> &
  Partial<
    Pick<
      ApprovalRecord,
      | 'answeredBy'
      | 'answeredAt'
      | 'approver'
      | 'authorization'
      | 'reason'
      | 'editedInput'
      | 'content'
      | 'action'
    >
  >

/** The latest state of a run, with its version and whether a resume claimed it. */
export type StoredRun = {
  readonly state: SerializedRunState
  readonly version: number
  readonly claimed: boolean
}

/** The outcome of `put` or `answer`: `conflict` carries the record the store holds. */
export type ApprovalWrite = { readonly kind: 'ok' | 'conflict'; readonly record: ApprovalRecord }

/** The outcome of `claimRun`: `conflict` carries the run the store holds. */
export type RunClaim =
  | { readonly kind: 'ok' | 'conflict'; readonly run: StoredRun }
  | { readonly kind: 'missing' }

/**
 * Persists approval requests and the latest state of their runs, implemented by an adapter.
 * Conflicts are values, never exceptions.
 * - `saveRun` stores a new latest state with a new version, unclaimed.
 * - `claimRun` claims the run when `version` is current and unclaimed, else returns `conflict`.
 * - `put` returns `conflict` when the `requestId` exists, and never overwrites it.
 * - `answer` applies `update` and increments the version when `version` is current; an unknown
 *   `requestId` gives `missing`.
 * - `pendingFor` lists stored `pending` records, by `createdAt`, for one assignee or all.
 */
export interface ApprovalStore {
  saveRun(runId: string, state: SerializedRunState): Promise<void>
  loadRun(runId: string): Promise<StoredRun | undefined>
  claimRun(runId: string, version: number): Promise<RunClaim>
  put(record: ApprovalRecord): Promise<ApprovalWrite>
  get(requestId: string): Promise<ApprovalRecord | undefined>
  answer(
    requestId: string,
    version: number,
    update: ApprovalUpdate,
  ): Promise<ApprovalWrite | { readonly kind: 'missing' }>
  pendingFor(query: { readonly assignee?: string }): Promise<readonly ApprovalRecord[]>
  forRun(runId: string): Promise<readonly ApprovalRecord[]>
}
