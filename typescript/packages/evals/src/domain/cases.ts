// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Cases from finished runs (ADR 0014, section 3). The input is the caller's or read from the run's
// own place, never guessed; the system message, which holds trusted instructions, is never copied.
import type { AgentEvent, JsonValue, RunInput, RunRecord } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import type { EvalCase, Expected, TrajectoryEntry } from './score.ts'
import { trajectoryEntry, trajectoryOf } from './trajectory.ts'

/** A case recorded from a run: its input, and the output and trajectory it expects. */
export type RunCase = EvalCase & { readonly input: string; readonly expected: Expected }

/** A finished run: its events with the caller's id and input, or a durable run record. */
export type RunSource =
  | { readonly id: string; readonly input: string; readonly events: readonly AgentEvent[] }
  | { readonly record: RunRecord; readonly id?: string }

function refuse(why: string): never {
  throw new LugosConfigError(`caseFromRun records only runs ended with end: ${why}`)
}

/** The output as JSON data; events and records are JSON-safe, so this copies it. */
function expectedOf(output: unknown, trajectory: TrajectoryEntry[]): Expected {
  if (output === undefined) return { trajectory }
  const json: JsonValue = JSON.parse(JSON.stringify(output))
  return { output: json, trajectory }
}

type Ending = Extract<AgentEvent, { readonly type: 'run.finished' | 'run.error' }>

function fromEvents(id: string, input: string, events: readonly AgentEvent[]): RunCase {
  if (input === '') throw new LugosConfigError('caseFromRun needs a non-empty input')
  const last = events.findLast(
    (event): event is Ending => event.type === 'run.finished' || event.type === 'run.error',
  )
  if (last === undefined) refuse('no run.finished')
  if (last.type === 'run.error') refuse(`run.error ${last.error.code ?? last.error.name}`)
  if (last.stopReason !== 'end') refuse(`stop reason ${last.stopReason}`)
  return { id, input, expected: expectedOf(last.output, trajectoryOf(events)) }
}

/** A run input as text. Until cases of parts (M20 T4), a media part is refused, never dropped. */
const textOf = (input: RunInput): string =>
  typeof input === 'string'
    ? input
    : input
        .map((part) => {
          if (part.type === 'text') return part.text
          throw new LugosConfigError(`caseFromRun reads no ${part.type} part yet`)
        })
        .join('')

function fromRecord(record: RunRecord, id = record.runId): RunCase {
  const { end, state, status } = record
  if (status !== 'ended' || end === undefined) refuse(`status ${status}`)
  if ('error' in end) refuse(`end.error ${end.error.code ?? end.error.name}`)
  if (end.stopReason !== 'end') refuse(`stop reason ${end.stopReason}`)
  // Without a conversation the run's input is its first user message, after any system message.
  // With one, stored exchanges come first, so only the state's own input is the run's.
  const user = state.messages.find((m) => m.role === 'user')
  const input = textOf(state.conversation?.input ?? (user?.role === 'user' ? user.content : ''))
  // Stored exchanges hold text only, so every tool-call part belongs to this run.
  const trajectory = state.messages.flatMap((message) =>
    message.role === 'assistant'
      ? message.content.flatMap((part) =>
          part.type === 'tool-call' ? [trajectoryEntry(part)] : [],
        )
      : [],
  )
  if (input === '') throw new LugosConfigError('caseFromRun found no user input in the record')
  return { id, input, expected: expectedOf(end.output, trajectory) }
}

/**
 * Builds a case from a run that ended with stop reason `end`: its input, its output as
 * `expected.output` and the tool calls the model asked for as `expected.trajectory`. Any other
 * end, a missing end or a record not yet ended throws `LugosConfigError` naming why.
 */
export function caseFromRun(source: RunSource): RunCase {
  return 'record' in source
    ? fromRecord(source.record, source.id)
    : fromEvents(source.id, source.input, source.events)
}
