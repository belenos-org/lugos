// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { RunParties } from '../domain/decision.ts'
import type { SerializedRunState } from '../domain/run-state.ts'
import type { JournalEntry, RunEnd, Save } from '../domain/transition.ts'

/** The right to execute a run and write its record; it has expired once `expiresAt ≤ now`. */
export type Lease = { readonly owner: string; readonly version: number; readonly expiresAt: number }

/** What a run store holds for one run (ADR 0008, section 1). JSON-safe. */
export type RunRecord = {
  readonly runId: string
  /** Set by `create` and never changed: beside the state, so that no rewrite of it loses them. */
  readonly parties?: RunParties
  readonly state: SerializedRunState
  readonly status: 'running' | 'interrupted' | 'ended'
  readonly end?: RunEnd
  /** The fencing token: only `acquire` increments it. */
  readonly version: number
  readonly lease?: Omit<Lease, 'version'>
  readonly journal: readonly JournalEntry[]
}

/** One write to a run record under its lease. */
export type RunWrite = {
  readonly state?: SerializedRunState
  readonly status?: RunRecord['status']
  readonly end?: RunEnd
  /** Replaces the journal entry with the same key, or adds it. */
  readonly entry?: JournalEntry
  /** The renewed expiry, or `null` to release the lease. */
  readonly expiresAt: number | null
}

/**
 * Keeps one record per run, implemented by an adapter. Conflicts and lost leases are values, and
 * the store never reads a clock.
 * - `create` stores a new record; when the run id exists it writes nothing and gives `conflict`.
 * - `acquire` succeeds only when `version` is current, the record is not `ended` and its lease is
 *   absent or expired at `now`: it increments `version`, sets the lease and the status `running`.
 * - `write` applies `update` only when the record is not `ended` and holds a lease with the given
 *   owner at the given version, else gives `lost`; it never changes `version`.
 * - Concurrent writes of distinct journal entries both persist; an `ended` record never changes.
 */
export interface RunStore {
  create(record: RunRecord): Promise<{ readonly kind: 'ok' | 'conflict' }>
  load(runId: string): Promise<RunRecord | undefined>
  acquire(
    runId: string,
    version: number,
    lease: Omit<Lease, 'version'>,
    now: number,
  ): Promise<
    { readonly kind: 'ok' | 'conflict'; readonly record: RunRecord } | { readonly kind: 'missing' }
  >
  write(
    runId: string,
    lease: Omit<Lease, 'expiresAt'>,
    update: RunWrite,
  ): Promise<{ readonly kind: 'ok' | 'lost' }>
}

/**
 * The port through which a durable run's shell executes its save points (ADR 0008, section 2). A
 * run has at most one save in flight. A misused port answers `lost`; it never throws.
 */
export interface SavePort {
  /** The journal the run starts with: empty for a new run, the record's for a resume. */
  readonly journal: readonly JournalEntry[]
  /** The run's parties, given to `authorize` and to the tools with each approval. */
  readonly parties?: RunParties
  save(save: Save): Promise<{ readonly kind: 'ok' | 'lost' }>
}
