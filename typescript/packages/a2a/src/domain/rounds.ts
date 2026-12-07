// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Where a tool call starts (ADR 0011, sections 8 to 10): round 0 with the model's message, or,
// on an approved resume, the next round of the same task with the human's reply. The carry and
// the answer come from a stored state the desk may not have written, so both are checked.
import { type JsonValue, type ToolError, toolError } from '@lugos/core'
import { isRecord } from './card.ts'
import { failed } from './reply.ts'

/** The message a tool call sends: its round, its text, and the task it continues, if any. */
export type Send = {
  readonly round: number
  readonly text: string
  readonly task?: { readonly taskId: string; readonly contextId: string }
}

/** The message to send, or why none is sent. */
export function startOf(
  input: unknown,
  carry: JsonValue | undefined,
  answer: JsonValue | undefined,
): Send | ToolError {
  if (!isRecord(input) || typeof input.message !== 'string') {
    return toolError('input_invalid', 'the input must be an object with a string message')
  }
  if (carry === undefined) return { round: 0, text: input.message }
  const { taskId, contextId, round } = isRecord(carry) ? carry : {}
  if (typeof taskId !== 'string' || typeof contextId !== 'string') {
    return failed('the A2A call’s carry is not one lugos wrote')
  }
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) {
    return failed('the A2A call’s carry is not one lugos wrote')
  }
  if (!isRecord(answer) || Object.keys(answer).length !== 1 || typeof answer.reply !== 'string') {
    return toolError('input_invalid', 'the answer must be an object holding only a string reply')
  }
  return { round, text: answer.reply, task: { taskId, contextId } }
}
