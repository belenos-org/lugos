// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The rules of the two stores (ADR 0030, section 12): versions, leases, one final answer. Each is
// decided on the record as read; the storage refuses the change if the record moved since.
import type {
  ApprovalRecord,
  ApprovalUpdate,
  ApprovalWrite,
  Lease,
  RunClaim,
  RunRecord,
  RunStore,
  RunWrite,
  SerializedRunState,
  StoredRun,
} from '@lugos/core'

/** What a rule answers, and the record it leaves; without `next`, nothing changes. */
export type Decision<Value, Answer> = { readonly answer: Answer; readonly next?: Value }
/** A rule, given the record as read, or undefined when there is none. */
export type Rule<Value, Answer> = (held: Value | undefined) => Decision<Value, Answer>
type Answer<Method extends keyof RunStore> = Awaited<ReturnType<RunStore[Method]>>

export const createRun =
  (record: RunRecord): Rule<RunRecord, Answer<'create'>> =>
  (held) =>
    held ? { answer: { kind: 'conflict' } } : { next: record, answer: { kind: 'ok' } }

export const acquireRun =
  (
    version: number,
    lease: Omit<Lease, 'version'>,
    now: number,
  ): Rule<RunRecord, Answer<'acquire'>> =>
  (held) => {
    if (held === undefined) return { answer: { kind: 'missing' } }
    const leased = held.lease !== undefined && now < held.lease.expiresAt
    if (held.version !== version || held.status === 'ended' || leased) {
      return { answer: { kind: 'conflict', record: held } }
    }
    const next = { ...held, version: version + 1, lease, status: 'running' } as const
    return { next, answer: { kind: 'ok', record: next } }
  }

export const writeRun =
  (
    { owner, version }: Omit<Lease, 'expiresAt'>,
    { entry, expiresAt, ...fields }: RunWrite,
  ): Rule<RunRecord, Answer<'write'>> =>
  (held) => {
    if (held?.lease?.owner !== owner || held.version !== version || held.status === 'ended') {
      return { answer: { kind: 'lost' } }
    }
    const { lease: _released, ...kept } = held
    const journal = entry
      ? [...held.journal.filter(({ key }) => key !== entry.key), entry]
      : held.journal
    const lease = expiresAt === null ? {} : { lease: { owner, expiresAt } }
    return { next: { ...kept, ...fields, journal, ...lease }, answer: { kind: 'ok' } }
  }

export const saveState =
  (state: SerializedRunState): Rule<StoredRun, void> =>
  (held) => ({
    next: { ...held, state, version: (held?.version ?? 0) + 1, claimed: false },
    answer: undefined,
  })

export const claimState =
  (version: number): Rule<StoredRun, RunClaim> =>
  (held) => {
    if (held === undefined) return { answer: { kind: 'missing' } }
    if (held.claimed || held.version !== version) return { answer: { kind: 'conflict', run: held } }
    const next = { ...held, claimed: true }
    return { next, answer: { kind: 'ok', run: next } }
  }

export const putRequest =
  (record: ApprovalRecord): Rule<ApprovalRecord, ApprovalWrite> =>
  (held) =>
    held
      ? { answer: { kind: 'conflict', record: held } }
      : { next: record, answer: { kind: 'ok', record } }

export const answerRequest =
  (
    version: number,
    update: ApprovalUpdate,
  ): Rule<ApprovalRecord, ApprovalWrite | { readonly kind: 'missing' }> =>
  (held) => {
    if (held === undefined) return { answer: { kind: 'missing' } }
    if (held.version !== version) return { answer: { kind: 'conflict', record: held } }
    const next = { ...held, ...update, version: version + 1 }
    return { next, answer: { kind: 'ok', record: next } }
  }
