// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audit sink (ADR 0017, section 6): one JSON-safe entry shape for the audited agent, the
// audited desk and the audited stores, with when, who, what and the ids that correlate them.
import type {
  AgentEvent,
  ApprovalRecord,
  ApprovalRequest,
  Approvals,
  Effect,
  HookName,
  SerializedRunState,
} from '@lugos/core'

/** One audit entry: strings, numbers and booleans only, absent fields omitted. */
export type AuditEntry = {
  readonly type:
    | 'run.started'
    | 'approval.applied'
    | 'hook.decision'
    | 'approval.raised'
    | 'run.ended'
    | 'approval.requested'
    | 'approval.answered'
    | 'run.claimed'
    | 'resume.refused'
    | 'run.released'
    | 'store.deleted'
    | 'store.pruned'
  /** The wrapper's clock, in milliseconds. */
  readonly at: number
  /** Who: the wrapper's actor, the answering actor or the asker. */
  readonly actor?: string
  readonly tenant?: string
  readonly agent?: string
  readonly runId?: string
  readonly requestId?: string
  readonly callId?: string
  readonly toolName?: string
  readonly effect?: Effect
  /** `hook.decision` only. */
  readonly hook?: HookName
  readonly store?: 'run' | 'approval' | 'conversation'
  /** The record a store entry is about. */
  readonly id?: string
  /** What happened: an answer status, a refusal, a decision kind, a stop reason, `error`, `ok`. */
  readonly outcome?: string
  /** A reason code: an error code, a not-ready reason, `decline` or `cancel`, `outcome_unknown`. */
  readonly code?: string
  readonly resumed?: boolean
  readonly count?: number
  readonly before?: number
  /** Free text, only with `content: 'entry'`. */
  readonly reason?: string
}

/** What an entry says before the wrapper adds its time, actor and tenant. */
export type AuditFields = Omit<AuditEntry, 'at'>

/** A free-text reason, kept only when the caller asked for content in entries. */
export const reasonOf = (content: boolean, text: string | undefined) =>
  content && text !== undefined ? { reason: text } : {}

/** The ids and the effect of an approval request. */
const requestIds = ({ requestId, call, effect }: ApprovalRequest) => ({
  requestId,
  ...(call && { callId: call.callId, toolName: call.name }),
  ...(effect && { effect }),
})

/** The ids and the effect of an approval record. */
export const recordIds = ({ runId, requestId, callId, toolName, effect }: ApprovalRecord) => ({
  runId,
  requestId,
  ...(callId !== undefined && { callId }),
  ...(toolName !== undefined && { toolName }),
  ...(effect !== undefined && { effect }),
})

/**
 * The entry an event of `run` gives, or none. A resumed run's `run.started` gives none: its
 * entries were written before its first pull (`resumeEntries`).
 */
export function eventEntry(
  event: AgentEvent,
  run: { readonly runId: string; readonly agent: string },
  content: boolean,
  resumed: boolean,
): AuditFields | undefined {
  const ids = { runId: run.runId, agent: run.agent }
  switch (event.type) {
    case 'run.started':
      return resumed ? undefined : { type: 'run.started', ...ids, resumed: false }
    case 'decision': {
      const { decision } = event
      if (decision.kind === 'proceed') return undefined
      const text = decision.kind === 'guide' ? decision.feedback : decision.reason
      const outcome = { hook: event.hook, outcome: decision.kind, ...reasonOf(content, text) }
      return { type: 'hook.decision', ...ids, ...outcome }
    }
    case 'interrupt': {
      const { request } = event
      const unknown = request.outcomeUnknown && { code: 'outcome_unknown' }
      const reason = reasonOf(content, request.reason)
      return { type: 'approval.raised', ...ids, ...requestIds(request), ...unknown, ...reason }
    }
    case 'run.finished':
      return { type: 'run.ended', ...ids, outcome: event.stopReason }
    case 'run.error': {
      const { code } = event.error
      return { type: 'run.ended', ...ids, outcome: 'error', ...(code !== undefined && { code }) }
    }
    default:
      return undefined
  }
}

/** The entries of a resume: its start, then each request of `state` with the answer applied. */
export function resumeEntries(
  state: SerializedRunState,
  approvals: Approvals,
  content: boolean,
): AuditFields[] {
  const ids = { runId: state.runId, agent: state.agent }
  const applied = state.approvals.flatMap((request): AuditFields[] => {
    const given = approvals[request.requestId]
    if (given === undefined) return []
    const answer =
      given.answer === 'approved'
        ? { outcome: given.input === undefined ? 'approved' : 'edited' }
        : { outcome: 'denied', ...(given.action && { code: given.action }) }
    const reason = given.answer === 'denied' ? reasonOf(content, given.reason) : {}
    return [{ type: 'approval.applied', ...ids, ...requestIds(request), ...answer, ...reason }]
  })
  return [{ type: 'run.started', ...ids, resumed: true }, ...applied]
}
