// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure rules of approval requests (ADR 0004, section 4): records from interrupts, expiry read
// from the clock's time, idempotent answers, and the answers a run resumes with.
import type {
  AgentEvent,
  ApprovalAnswer,
  ApprovalRecord,
  ApprovalRequest,
  Approvals,
  ApprovalUpdate,
  JsonValue,
  SerializedRunState,
} from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { checkElicitation } from './elicitation.ts'

/** An `interrupt` event: an approval request and the state to resume from. */
export type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

/**
 * Who may answer the requests of an interrupt, and how long they stay answerable. An elicitation
 * request is assigned to its `asker` alone, the user it asks; recording one needs `asker`.
 */
export type RecordOptions = {
  readonly assignees: readonly string[]
  /** Milliseconds from the time of `record`; a request expires once `expiresAt` is reached. */
  readonly ttlMs: number
  readonly asker?: string
}

/** A human's answer, with the actor recorded as `answeredBy`. */
export type AnswerInput = ApprovalAnswer & { readonly actor: string }

/** The `interrupt` events among one event or a run's events; they must share one run. */
export function interruptsOf(events: AgentEvent | readonly AgentEvent[]): InterruptEvent[] {
  const list = 'type' in events ? [events] : events
  const found = list.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
  if (new Set(found.map((event) => event.state.runId)).size > 1) {
    throw new LugosConfigError('record takes the interrupts of one run at a time')
  }
  return found
}

/** One pending record per interrupt, created at `now`, with the request's effect and reason. */
export function newRecords(
  interrupts: readonly InterruptEvent[],
  { assignees, ttlMs, asker }: RecordOptions,
  now: number,
): ApprovalRecord[] {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new LugosConfigError(`ttlMs must be a positive number of milliseconds, not ${ttlMs}`)
  }
  return interrupts.map(({ request, state }) => {
    const { requestId, reason, call, effect, elicitation, outcomeUnknown } = request
    let owners = [...assignees]
    if (elicitation) {
      if (asker === undefined) throw new LugosConfigError('an elicitation is recorded with asker')
      owners = [asker]
    }
    return {
      requestId,
      runId: state.runId,
      ...(call && { callId: call.callId, toolName: call.name, input: parsed(call.input) }),
      ...(effect && { effect }),
      ...(elicitation && { elicitation }),
      ...(outcomeUnknown && { outcomeUnknown }),
      requestReason: reason,
      assignees: owners,
      createdAt: now,
      expiresAt: now + ttlMs,
      status: 'pending',
      version: 0,
    }
  })
}

/** The model's input as JSON, or its text when it does not parse. */
function parsed(input: string): JsonValue {
  try {
    return JSON.parse(input)
  } catch {
    return input
  }
}

/** The record as read at `now`: a pending request past its `expiresAt` reads as `expired`. */
export function readAt(record: ApprovalRecord, now: number): ApprovalRecord {
  return record.status === 'pending' && now >= record.expiresAt
    ? { ...record, status: 'expired' }
    : record
}

/**
 * What an answer does to a record read at `now`: write an update, or return an outcome. An
 * elicitation answered by anyone but its assignees is `forbidden`; an answer that does not fit
 * its request (see `fits`) is `invalid`.
 */
export function decideAnswer(
  record: ApprovalRecord,
  input: AnswerInput,
  now: number,
):
  | { readonly kind: 'write'; readonly update: ApprovalUpdate }
  | { readonly kind: 'ok' | 'conflict' | 'expired'; readonly record: ApprovalRecord }
  | { readonly kind: 'invalid' | 'forbidden' } {
  if (record.elicitation && !record.assignees.includes(input.actor)) return { kind: 'forbidden' }
  if (!fits(record, input)) return { kind: 'invalid' }
  const update = updateFor(input, now)
  if (record.status === 'pending') return { kind: 'write', update }
  if (record.status === 'expired') return { kind: 'expired', record }
  const same =
    record.status === update.status &&
    record.answeredBy === update.answeredBy &&
    record.action === update.action &&
    sameJson(record.editedInput, update.editedInput) &&
    sameJson(record.content, update.content)
  return { kind: same ? 'ok' : 'conflict', record }
}

/**
 * An elicitation is approved with `content` that its form accepts and no `input`, or denied;
 * any other request takes neither `content` nor `action`, and an unknown outcome no `input`.
 */
function fits({ elicitation, outcomeUnknown }: ApprovalRecord, input: AnswerInput): boolean {
  if (input.answer === 'denied') return elicitation !== undefined || input.action === undefined
  if (outcomeUnknown !== undefined && input.input !== undefined) return false
  if (elicitation === undefined) return input.content === undefined
  return (
    input.input === undefined &&
    input.content !== undefined &&
    checkElicitation(elicitation.requestedSchema, input.content).length === 0
  )
}

/** A declined or cancelled elicitation keeps MCP's `action`, with reason `declined` or `cancelled`. */
function updateFor(input: AnswerInput, now: number): ApprovalUpdate {
  const answered = { answeredBy: input.actor, answeredAt: now }
  if (input.answer === 'denied') {
    const { action, reason } = input
    return {
      status: 'denied',
      ...answered,
      ...(action !== undefined
        ? { action, reason: action === 'decline' ? 'declined' : 'cancelled' }
        : reason !== undefined && { reason }),
    }
  }
  if (input.content !== undefined) {
    return { status: 'approved', ...answered, content: input.content, action: 'accept' }
  }
  return input.input === undefined
    ? { status: 'approved', ...answered }
    : { status: 'edited', ...answered, editedInput: input.input }
}

/**
 * Whether a resume for `agent` may read the stored run state: always when no agent is named,
 * else only the state that agent recorded. Any other agent reads it as missing.
 */
export function resumableBy(state: SerializedRunState, agent: string | undefined): boolean {
  return agent === undefined || state.agent === agent
}

/** Each request's stored record, or undefined when it has none or one of another run or call. */
export function recordsFor(
  runId: string,
  requests: readonly ApprovalRequest[],
  stored: readonly (ApprovalRecord | undefined)[],
): (ApprovalRecord | undefined)[] {
  return requests.map((request, index) => {
    const record = stored[index]
    return record?.runId === runId && record.callId === request.call?.callId ? record : undefined
  })
}

/**
 * The answers a run resumes with, or the records still pending, from `recordsFor`'s records. A
 * request without a record, or with an expired one, resumes as denied.
 */
export function answersFor(
  requests: readonly ApprovalRequest[],
  records: readonly (ApprovalRecord | undefined)[],
): { readonly pending: readonly ApprovalRecord[] } | { readonly approvals: Approvals } {
  const pending = records.filter((record): record is ApprovalRecord => record?.status === 'pending')
  if (pending.length > 0) return { pending }
  return {
    approvals: Object.fromEntries(
      requests.map(({ requestId }, index) => [requestId, answerOf(records[index])]),
    ),
  }
}

function answerOf(record: ApprovalRecord | undefined): ApprovalAnswer {
  switch (record?.status) {
    case 'approved':
      return {
        answer: 'approved',
        ...(record.content !== undefined && { content: record.content }),
      }
    case 'edited':
      return {
        answer: 'approved',
        ...(record.editedInput !== undefined && { input: record.editedInput }),
      }
    case 'expired':
      return { answer: 'denied', reason: 'expired' }
    default:
      return {
        answer: 'denied',
        ...(record?.reason !== undefined && { reason: record.reason }),
        ...((record?.action === 'decline' || record?.action === 'cancel') && {
          action: record.action,
        }),
      }
  }
}

/** Deep equality of JSON data, whatever the key order. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(Reflect.get(a, key), Reflect.get(b, key)))
  )
}
