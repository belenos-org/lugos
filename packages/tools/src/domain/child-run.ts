// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A child run as a tool outcome (ADR 0016, section 11): a `tool_failed` naming why it stopped,
// or, when it is interrupted, a returned ask carrying its state; and, on an approved resume, the
// child's answers read from the parent's.
import {
  type ApprovalRequest,
  type Approvals,
  type JsonValue,
  type RunResult,
  type SerializedRunState,
  type ToolElicitation,
  type ToolError,
  toolElicitation,
  toolError,
} from '@lugos/core'
import { isRecord } from './todos.ts'

/** Where a resumed call starts: the child's segment and its state. */
export type Carried = { readonly round: number; readonly state: SerializedRunState }

const failed = (message: string): ToolError => toolError('tool_failed', message)

/** The fields of a serialized state the agent tool reads; the core checks the rest on resume. */
function isState(value: unknown): value is SerializedRunState {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.runId === 'string' &&
    Array.isArray(value.approvals) &&
    value.approvals.every((request) => isRecord(request) && typeof request.requestId === 'string')
  )
}

/** The carry of a returned ask, read back: lugos wrote it, but it comes from a stored state. */
export function readCarry(carry: JsonValue): Carried | ToolError {
  const { round, state } = isRecord(carry) ? carry : {}
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || !isState(state)) {
    return failed('the agent tool’s carry is not one lugos wrote')
  }
  return { round, state }
}

/** The child's answers: the ask's content for one elicitation, else one boolean per request. */
export function answersOf(state: SerializedRunState, answer: JsonValue | undefined): Approvals {
  const [only] = state.approvals
  if (only?.elicitation !== undefined) {
    const content = answer === undefined ? {} : { content: answer }
    return { [only.requestId]: { answer: 'approved', ...content } }
  }
  const fields = isRecord(answer) ? answer : {}
  return Object.fromEntries(
    state.approvals.map(({ requestId }) => [
      requestId,
      fields[requestId] === true ? { answer: 'approved' } : { answer: 'denied' },
    ]),
  )
}

const describe = ({ reason, call, effect }: ApprovalRequest): string =>
  call === undefined ? reason : `${reason} (tool ${call.name}, effect ${effect ?? 'unknown'})`

/** The ask for an interrupted child, whose state the carry holds, or why it cannot be asked. */
function askFor(
  name: string,
  state: SerializedRunState,
  round: number,
): ToolElicitation | ToolError {
  const requests = state.approvals
  const questions = requests.filter((request) => request.elicitation !== undefined)
  const carry = { round: round + 1, state }
  const [only] = requests
  if (only?.elicitation !== undefined && requests.length === 1) {
    return toolElicitation(only.elicitation, carry)
  }
  if (questions.length > 0) {
    return failed(
      `the subagent ${name} asks ${questions.length} question(s) and ${requests.length - questions.length} approval(s) at once: an agent tool forwards one question, or approvals only`,
    )
  }
  const properties = Object.fromEntries(
    requests.map((request) => [
      request.requestId,
      { type: 'boolean', title: 'Approve', description: describe(request) },
    ]),
  )
  const requestedSchema = { type: 'object', properties, required: Object.keys(properties) }
  return toolElicitation(
    { message: `The subagent ${name} asks for approval.`, requestedSchema },
    carry,
  )
}

/** Why a child that did not end cannot give a value: an ask, or a `tool_failed`; else `undefined`. */
export function stopped(
  name: string,
  { error, stopReason, state }: RunResult,
  round: number,
): ToolElicitation | ToolError | undefined {
  if (error !== undefined) {
    return failed(`the subagent ${name} failed with ${error.code ?? error.name}: ${error.message}`)
  }
  if (stopReason === 'interrupted' && state !== undefined) return askFor(name, state, round)
  return stopReason === 'end' ? undefined : failed(`the subagent ${name} stopped: ${stopReason}`)
}
