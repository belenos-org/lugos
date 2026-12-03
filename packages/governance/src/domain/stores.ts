// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The data of managed stores (ADR 0017, sections 2 to 4): scopes, record labels, list and prune
// queries, summaries, and the core's record shapes with typed slots for sealed values.
import type { ApprovalRecord, RunRecord, RunWrite, StoredRun } from '@lugos/core'

/** The caller's metadata on a record: string keys and values, never read by lugos. */
export type RecordLabels = Readonly<Record<string, string>>

/**
 * Where a managed store method acts. `tenant` partitions every method: an absent tenant is its
 * own partition, never a wildcard. `labels` are written on the records a call creates.
 */
export type Scope = { readonly tenant?: string; readonly labels?: RecordLabels }

/** A page request of `list`: closed filters on clear fields, ordered by `(updatedAt, id)`. */
export type ListQuery = {
  /** An integer from 1 to 1,000. */
  readonly limit: number
  /** Opaque, from the previous page. */
  readonly cursor?: string
  /** Every given label equal. */
  readonly labels?: RecordLabels
  /** `updatedAt` < this. */
  readonly updatedBefore?: number
  /** `updatedAt` ≥ this. */
  readonly updatedAfter?: number
  /** Run stores only. */
  readonly status?: readonly RunRecord['status'][]
}

/** One listed record: never its state, inputs or outputs. */
export type StoreSummary = {
  readonly id: string
  /** The time of the record's last write, from the adapter's clock. */
  readonly updatedAt: number
  readonly labels: RecordLabels
  /** Run stores only. */
  readonly status?: RunRecord['status']
}

/** A page of summaries; `cursor` is absent on the last page. */
export type ListPage = { readonly items: readonly StoreSummary[]; readonly cursor?: string }

/** Which records `prune` deletes: those last written before `before`. */
export type PruneQuery = {
  /** Finite: compared with the times of the adapter's clock. */
  readonly before: number
  /** An integer from 1 to 1,000: the most records one call deletes. */
  readonly limit?: number
  /** Run stores only; default `['ended']`. A `running` record is never pruned. */
  readonly status?: readonly ('ended' | 'interrupted')[]
}

/** `RunRecord` with a state slot of type `State`. */
export type RunRecordOf<State> = Omit<RunRecord, 'state'> & { readonly state: State }
/** `RunWrite` with a state slot of type `State`. */
export type RunWriteOf<State> = Omit<RunWrite, 'state'> & { readonly state?: State }
/** `StoredRun` with a state slot of type `State`. */
export type StoredRunOf<State> = Omit<StoredRun, 'state'> & { readonly state: State }
/** The outcome of `claimRun` over `StoredRunOf<State>`. */
export type RunClaimOf<State> =
  | { readonly kind: 'ok' | 'conflict'; readonly run: StoredRunOf<State> }
  | { readonly kind: 'missing' }
/** `ApprovalRecord` with an elicitation slot of type `Ask`. */
export type ApprovalRecordOf<Ask> = Omit<ApprovalRecord, 'elicitation'> & {
  readonly elicitation?: Ask
}
/** The outcome of `put` or `answer` over `ApprovalRecordOf<Ask>`. */
export type ApprovalWriteOf<Ask> = {
  readonly kind: 'ok' | 'conflict'
  readonly record: ApprovalRecordOf<Ask>
}
