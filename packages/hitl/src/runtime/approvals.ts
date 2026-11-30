// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Approval requests over an ApprovalStore (ADR 0004, section 4): the store compares and sets
// versions, and this module owns idempotency, expiry and the single resume of a run.
import type {
  AgentEvent,
  ApprovalRecord,
  ApprovalStore,
  Approvals,
  ApprovalWrite,
  Clock,
  SerializedRunState,
} from '@lugos/core'
import {
  type AnswerInput,
  answersFor,
  decideAnswer,
  interruptsOf,
  newRecords,
  type RecordOptions,
  readAt,
  resumableBy,
  sameJson,
} from '../domain/requests.ts'

/**
 * The outcome of `answer`: `conflict` and `expired` carry the record as read. `invalid` and
 * `forbidden` wrote nothing.
 */
export type AnswerOutcome =
  | { readonly kind: 'ok' | 'conflict' | 'expired'; readonly record: ApprovalRecord }
  | { readonly kind: 'missing' | 'invalid' | 'forbidden' }

/**
 * What `resumeOptions` returns; `ready: true` means this caller claimed the run, at `version`,
 * which `release` takes.
 */
export type ResumeReadiness =
  | {
      readonly ready: true
      readonly resume: SerializedRunState
      readonly approvals: Approvals
      readonly version: number
    }
  | { readonly ready: false; readonly pending: readonly ApprovalRecord[] }
  | { readonly ready: false; readonly reason: 'claimed' | 'missing' }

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

export function createApprovals({
  store,
  clock,
}: {
  readonly store: ApprovalStore
  readonly clock: Clock
}): ApprovalDesk {
  return {
    async record(events, options) {
      const interrupts = interruptsOf(events)
      const writes: ApprovalWrite[] = []
      for (const record of newRecords(interrupts, options, clock.now())) {
        writes.push(await store.put(record))
      }
      const [first] = interrupts
      if (first !== undefined) {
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
      const requests = run.state.approvals
      const stored = await Promise.all(requests.map(({ requestId }) => store.get(requestId)))
      const now = clock.now()
      const answers = answersFor(
        runId,
        requests,
        stored.map((record) => record && readAt(record, now)),
      )
      if ('pending' in answers) return { ready: false, pending: answers.pending }
      const claim = await store.claimRun(runId, run.version)
      if (claim.kind !== 'ok') return { ready: false, reason: 'claimed' }
      const { state, version } = claim.run
      return { ready: true, resume: state, approvals: answers.approvals, version }
    },

    async release(runId, version) {
      const run = await store.loadRun(runId)
      if (run?.claimed === true && run.version === version) await store.saveRun(runId, run.state)
    },

    async runAgent(runId) {
      return (await store.loadRun(runId))?.state.agent
    },

    async queue({ assignee }) {
      const now = clock.now()
      const pending = await store.pendingFor({ assignee })
      return pending.filter((record) => readAt(record, now).status === 'pending')
    },
  }
}
