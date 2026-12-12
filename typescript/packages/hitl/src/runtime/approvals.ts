// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Approval requests over an ApprovalStore (ADR 0004, section 4): the store compares and sets
// versions, and this module owns idempotency, expiry and the single resume of a run. With `runs`
// (ADR 0008, section 8), run state lives in a RunStore under leases instead.
import type {
  AgentEvent,
  ApprovalRecord,
  ApprovalStore,
  Approvals,
  ApprovalWrite,
  Clock,
  IdGen,
  RunEnd,
  RunParties,
  RunStore,
  SavePort,
  SerializedRunState,
} from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import {
  type AnswerInput,
  answersFor,
  decideAnswer,
  holdsToken,
  type InterruptEvent,
  interruptsOf,
  newRecords,
  type RecordOptions,
  readAt,
  recordsFor,
  resumableBy,
  sameJson,
} from '../domain/requests.ts'
import { savePort } from './save-port.ts'

/**
 * The outcome of `answer`: `conflict` and `expired` carry the record as read. `invalid` and
 * `forbidden` wrote nothing.
 */
export type AnswerOutcome =
  | { readonly kind: 'ok' | 'conflict' | 'expired'; readonly record: ApprovalRecord }
  | { readonly kind: 'missing' | 'invalid' | 'forbidden' }

/**
 * What `resumeOptions` returns; `ready: true` means this caller claimed the run, at `version`,
 * which `release` takes. A desk with `runs` also gives `durable`, the save port of the resumed
 * run, and the reasons `unrecorded` (the interrupt events of a run whose requests have no
 * approval record yet) and `ended` (the run's stored end).
 */
export type ResumeReadiness =
  | {
      readonly ready: true
      readonly resume: SerializedRunState
      readonly approvals: Approvals
      readonly version: number
      readonly durable?: SavePort
    }
  | { readonly ready: false; readonly pending: readonly ApprovalRecord[] }
  | { readonly ready: false; readonly reason: 'claimed' | 'missing' }
  | {
      readonly ready: false
      readonly reason: 'unrecorded'
      readonly requests: readonly InterruptEvent[]
    }
  | { readonly ready: false; readonly reason: 'ended'; readonly end: RunEnd }

/** What the `resumeOptions` of a desk with `runs` returns: a ready run has its `durable` port. */
export type DurableReadiness =
  | (Extract<ResumeReadiness, { readonly ready: true }> & { readonly durable: SavePort })
  | Exclude<ResumeReadiness, { readonly ready: true }>

/** Where a desk keeps durable runs: a run store, the lease owners' ids and the lease length. */
export type DurableRuns = {
  readonly store: RunStore
  readonly ids: IdGen
  readonly leaseMs: number
}

/** Records, answers, queues and resumes approval requests. Every time comes from `clock`. */
export interface ApprovalDesk {
  /**
   * Stores the requests of a run's `interrupt` events, pending, and the run's latest state once.
   * Returns one write per request: `conflict` when its `requestId` was already stored.
   */
  record(
    events: AgentEvent | readonly AgentEvent[],
    options: RecordOptions,
  ): Promise<readonly ApprovalWrite[]>
  /** The record as read now, so an overdue pending request reads as `expired`. */
  get(requestId: string): Promise<ApprovalRecord | undefined>
  /**
   * Answers a pending request; repeating the same answer returns the same record. An elicitation
   * is answered only by its asker, else `forbidden`, approved with `content` its form accepts
   * (stored with `action: 'accept'`) or denied, possibly with MCP's `action`. Other requests
   * take neither `content` nor `action`. An answer that does not fit is `invalid`.
   */
  answer(requestId: string, input: AnswerInput): Promise<AnswerOutcome>
  /**
   * The options to resume the run with once every request of its latest state is answered. With
   * `agent`, a run that another agent recorded reads as `missing` and stays unclaimed.
   */
  resumeOptions(runId: string, options?: { readonly agent?: string }): Promise<ResumeReadiness>
  /**
   * Gives up a claim that `resumeOptions` took at `version` and whose run could not start: when
   * the run is still claimed at that version, saves its state again, unclaimed. The answers stay.
   */
  release(runId: string, version: number): Promise<void>
  /** The name of the agent whose state the store holds for the run; undefined for none. */
  runAgent(runId: string): Promise<string | undefined>
  /** The assignee's pending requests, by creation time; expired ones are left out. */
  queue(query: { readonly assignee: string }): Promise<readonly ApprovalRecord[]>
}

/** A desk created with `runs`: run state lives in its run store, under leases. */
export interface DurableDesk extends ApprovalDesk {
  /**
   * The save port of a new run, to pass as `durable` to `agent.run`; one port per run. The run
   * record keeps `parties`, references and never tokens: a signed token is refused.
   */
  durableRun(options?: { readonly parties?: RunParties | undefined }): SavePort
  resumeOptions(runId: string, options?: { readonly agent?: string }): Promise<DurableReadiness>
}

export type DeskOptions = {
  readonly store: ApprovalStore
  readonly clock: Clock
  readonly runs?: DurableRuns
}

export function createApprovals(options: DeskOptions & { readonly runs: DurableRuns }): DurableDesk
export function createApprovals(options: DeskOptions): ApprovalDesk
export function createApprovals({ store, clock, runs }: DeskOptions): ApprovalDesk {
  if (
    runs !== undefined &&
    (runs.ids === undefined || !(Number.isInteger(runs.leaseMs) && runs.leaseMs > 0))
  ) {
    throw new LugosConfigError(`runs needs ids and a positive integer leaseMs, not ${runs.leaseMs}`)
  }
  /** The request records of a run's requests as read now; see `recordsFor`. */
  async function recordsOf(runId: string, state: SerializedRunState) {
    const stored = await Promise.all(state.approvals.map(({ requestId }) => store.get(requestId)))
    const now = clock.now()
    return recordsFor(
      runId,
      state.approvals,
      stored.map((record) => record && readAt(record, now)),
    )
  }

  const desk: ApprovalDesk = {
    async record(events, options) {
      const interrupts = interruptsOf(events)
      const [first] = interrupts
      if (runs && first && (await runs.store.load(first.state.runId)) === undefined) {
        throw new LugosConfigError(`run ${first.state.runId} has no run record: run it durable`)
      }
      const writes: ApprovalWrite[] = []
      for (const record of newRecords(interrupts, options, clock.now())) {
        writes.push(await store.put(record))
      }
      if (first !== undefined && runs === undefined) {
        const { runId } = first.state
        const stored = await store.loadRun(runId)
        if (!sameJson(stored?.state, first.state)) await store.saveRun(runId, first.state)
      }
      return writes
    },

    async get(requestId) {
      const record = await store.get(requestId)
      return record && readAt(record, clock.now())
    },

    async answer(requestId, input) {
      const stored = await store.get(requestId)
      if (stored === undefined) return { kind: 'missing' }
      const now = clock.now()
      const decided = decideAnswer(readAt(stored, now), input, now)
      if (decided.kind !== 'write') return decided
      const written = await store.answer(requestId, stored.version, decided.update)
      if (written.kind !== 'conflict') return written
      const again = decideAnswer(readAt(written.record, now), input, now)
      return again.kind === 'write' ? written : again
    },

    async resumeOptions(runId, options = {}) {
      const run = await store.loadRun(runId)
      if (run === undefined || !resumableBy(run.state, options.agent)) {
        return { ready: false, reason: 'missing' }
      }
      if (run.claimed) return { ready: false, reason: 'claimed' }
      const answers = answersFor(
        run.state.approvals,
        await recordsOf(runId, run.state),
        clock.now(),
      )
      if ('pending' in answers) return { ready: false, pending: answers.pending }
      const claim = await store.claimRun(runId, run.version)
      if (claim.kind !== 'ok') return { ready: false, reason: 'claimed' }
      const { state, version } = claim.run
      return { ready: true, resume: state, approvals: answers.approvals, version }
    },

    async release(runId, version) {
      if (runs === undefined) {
        const run = await store.loadRun(runId)
        if (run?.claimed === true && run.version === version) await store.saveRun(runId, run.state)
        return
      }
      const record = await runs.store.load(runId)
      if (record?.lease === undefined || record.version !== version) return
      // An interrupt state (no `saved`) was never resumed: it reads `interrupted` again.
      const status = record.state.saved === undefined ? { status: 'interrupted' as const } : {}
      await runs.store.write(
        runId,
        { owner: record.lease.owner, version },
        { ...status, expiresAt: null },
      )
    },

    async runAgent(runId) {
      const run = runs ? await runs.store.load(runId) : await store.loadRun(runId)
      return run?.state.agent
    },

    async queue({ assignee }) {
      const now = clock.now()
      const pending = await store.pendingFor({ assignee })
      return pending.filter((record) => readAt(record, now).status === 'pending')
    },
  }
  if (runs === undefined) return desk

  const durable: DurableDesk = {
    ...desk,
    durableRun({ parties } = {}) {
      if (holdsToken([parties?.agent, parties?.user])) {
        throw new LugosConfigError('a party holds a signed token, not a reference')
      }
      return savePort(runs, clock, { owner: runs.ids.next(), version: 0 }, [], { parties })
    },

    async resumeOptions(runId, options = {}) {
      const record = await runs.store.load(runId)
      if (record === undefined || !resumableBy(record.state, options.agent)) {
        return { ready: false, reason: 'missing' }
      }
      if (record.status === 'ended' && record.end)
        return { ready: false, reason: 'ended', end: record.end }
      const now = clock.now()
      if (record.lease !== undefined && now < record.lease.expiresAt) {
        return { ready: false, reason: 'claimed' }
      }
      const { state } = record
      const records = await recordsOf(runId, state)
      if (records.includes(undefined)) {
        const requests = state.approvals.map((request) => ({
          type: 'interrupt' as const,
          request,
          state,
        }))
        return { ready: false, reason: 'unrecorded', requests }
      }
      const answers = answersFor(state.approvals, records, now)
      if ('pending' in answers) return { ready: false, pending: answers.pending }
      const owner = runs.ids.next()
      const lease = { owner, expiresAt: now + runs.leaseMs }
      const acquired = await runs.store.acquire(runId, record.version, lease, now)
      if (acquired.kind !== 'ok') return { ready: false, reason: 'claimed' }
      const { version, journal, parties } = acquired.record
      return {
        ready: true,
        resume: acquired.record.state,
        approvals: answers.approvals,
        version,
        durable: savePort(runs, clock, { owner, version }, journal, { runId, parties }),
      }
    },
  }
  return durable
}
