// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audit sink (ADR 0017, section 6): one JSON-safe entry shape for the audited agent, the
// audited desk and the audited stores, with when, who, what and the ids that correlate them.
import type {
  AgentEvent,
  ApprovalRecord,
  ApprovalRequest,
  Approvals,
  AuthorizationRef,
  Effect,
  HookName,
  PartyRef,
  RunParties,
  SerializedRunState,
} from '@lugos/core'

/**
 * One audit entry, absent fields omitted: strings, numbers and booleans, and the references of
 * the parties, which no option hides. They are personal data when a subject names a person.
 */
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
  /** The agent that acts and the user it acts for, when the run's save port has them. */
  readonly parties?: RunParties
  /** Who answered, and the reference of the grant: on `approval.answered` and `approval.applied`. */
  readonly approver?: PartyRef
  readonly authorization?: AuthorizationRef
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
  /**
   * A reason code: an error code, a not-ready reason, `decline` or `cancel`, `outcome_unknown`,
   * `lapsed`.
   */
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

/** The references an answer came with. */
export const answerRefs = ({
  approver,
  authorization,
}: Pick<ApprovalRecord, 'approver' | 'authorization'>) => ({
  ...(approver && { approver }),
  ...(authorization && { authorization }),
})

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
  run: Pick<AuditFields, 'agent' | 'parties'> & { readonly runId: string },
  content: boolean,
  resumed: boolean,
): AuditFields | undefined {
  const ids = run
  switch (event.type) {
    case 'run.started':
      return resumed ? undefined : { type: 'run.started', ...ids, resumed: false }
    case 'decision': {
      const { decision } = event
      if (decision.kind === 'proceed') return undefined
      const text = decision.kind === 'guide' ? decision.feedback : decision.reason
      const outcome = { hook: event.hook, outcome: decision.kind, ...reasonOf(content, text) }
      const about = event.requestId !== undefined && { requestId: event.requestId }
      return { type: 'hook.decision', ...ids, ...about, ...outcome }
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
  parties?: RunParties,
): AuditFields[] {
  const ids = { runId: state.runId, agent: state.agent, ...(parties && { parties }) }
  const applied = state.approvals.flatMap((request): AuditFields[] => {
    const given = approvals[request.requestId]
    if (given === undefined) return []
    const answer =
      given.answer === 'approved'
        ? {
            outcome: given.input === undefined ? 'approved' : 'edited',
            ...(given.lapsed && { code: 'lapsed' }),
          }
        : { outcome: 'denied', ...(given.action && { code: given.action }) }
    const reason = given.answer === 'denied' ? reasonOf(content, given.reason) : {}
    const said = { ...answer, ...answerRefs(given), ...reason }
    return [{ type: 'approval.applied', ...ids, ...requestIds(request), ...said }]
  })
  return [{ type: 'run.started', ...ids, resumed: true }, ...applied]
}
