// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The run status derived from a run record and the time, and its MCP Tasks and A2A task states
// (ADR 0008, section 7). Pure: no clock, no store.
import type { JsonValue, RunRecord, SerializableError, StopReason } from '@lugos/core'

/** The stop reason of a finished run: an interrupted run is not finished. */
export type FinishedStopReason = Exclude<StopReason, 'interrupted'>

/** A run's status, derived from its record and the time by `runStatus`. JSON-safe. */
export type RunStatus =
  | { readonly kind: 'running' | 'stranded' | 'interrupted' }
  | {
      readonly kind: 'finished'
      readonly stopReason: FinishedStopReason
      readonly output?: JsonValue
    }
  | { readonly kind: 'failed'; readonly error: SerializableError }

/** MCP Tasks' `TaskStatus` (extension `io.modelcontextprotocol/tasks`, 2026-07-28). */
export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'cancelled' | 'failed'

/** A2A 1.0.1's `TaskState`, in its JSON form (the enum name). */
export type A2aTaskState =
  | 'TASK_STATE_UNSPECIFIED'
  | 'TASK_STATE_SUBMITTED'
  | 'TASK_STATE_WORKING'
  | 'TASK_STATE_COMPLETED'
  | 'TASK_STATE_FAILED'
  | 'TASK_STATE_CANCELED'
  | 'TASK_STATE_INPUT_REQUIRED'
  | 'TASK_STATE_REJECTED'
  | 'TASK_STATE_AUTH_REQUIRED'

/**
 * The status of a run as its record reads at `now`: `running` while its lease is live, `stranded`
 * once the lease is absent or `expiresAt ≤ now`, `interrupted`, `finished` with the stop reason and
 * output of its `RunEnd`, or `failed` with its error. An interrupted run whose every request is
 * `held`, already answered, is `stranded`: it needs a resume and no human.
 */
export function runStatus(record: RunRecord, now: number): RunStatus {
  if (record.status === 'running') {
    const live = record.lease !== undefined && now < record.lease.expiresAt
    return { kind: live ? 'running' : 'stranded' }
  }
  if (record.status === 'interrupted') {
    // A held request has its answer: a run with no other one waits for a resume, not for a human.
    const requests = record.state.approvals
    const held = requests.length > 0 && requests.every((request) => request.held !== undefined)
    return { kind: held ? 'stranded' : 'interrupted' }
  }
  const end = record.end
  // An `ended` record always holds its `RunEnd`; a store that lost it reads as failed.
  if (end === undefined) return { kind: 'failed', error: ENDLESS }
  if ('error' in end) return { kind: 'failed', error: end.error }
  if (end.stopReason === 'interrupted') return { kind: 'interrupted' }
  return end.output === undefined
    ? { kind: 'finished', stopReason: end.stopReason }
    : { kind: 'finished', stopReason: end.stopReason, output: end.output }
}

const ENDLESS: SerializableError = {
  name: 'Error',
  message: 'The run record ended without its end.',
}

/** A run status as one key: its kind, or its stop reason when finished. */
type StatusKey = Exclude<RunStatus['kind'], 'finished'> | FinishedStopReason

/** ADR 0008, section 7: each run status's MCP `TaskStatus` and A2A `TaskState`. */
const TASK_STATES: Readonly<Record<StatusKey, readonly [McpTaskStatus, A2aTaskState]>> = {
  running: ['working', 'TASK_STATE_WORKING'],
  stranded: ['working', 'TASK_STATE_WORKING'],
  interrupted: ['input_required', 'TASK_STATE_INPUT_REQUIRED'],
  end: ['completed', 'TASK_STATE_COMPLETED'],
  max_steps: ['completed', 'TASK_STATE_FAILED'],
  budget: ['completed', 'TASK_STATE_FAILED'],
  denied: ['completed', 'TASK_STATE_REJECTED'],
  aborted: ['cancelled', 'TASK_STATE_CANCELED'],
  failed: ['completed', 'TASK_STATE_FAILED'],
}

const taskStates = (status: RunStatus) =>
  TASK_STATES[status.kind === 'finished' ? status.stopReason : status.kind]

/**
 * The MCP `TaskStatus` of a run status. An ended run is `completed`, its result carrying any
 * error, except an aborted one, `cancelled`; MCP's `failed` is for JSON-RPC errors and is never
 * produced.
 */
export function mcpTaskStatus(status: RunStatus): McpTaskStatus {
  return taskStates(status)[0]
}

/**
 * The A2A `TaskState` of a run status. `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` and
 * `TASK_STATE_AUTH_REQUIRED` are never produced.
 */
export function a2aTaskState(status: RunStatus): A2aTaskState {
  return taskStates(status)[1]
}
