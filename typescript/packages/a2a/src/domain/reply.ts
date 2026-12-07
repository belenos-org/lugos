// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a `SendMessage` reply gives the model (ADR 0011, sections 8 and 9), read from its JSON: a
// value, an ask for a task in `INPUT_REQUIRED`, or a `tool_failed` error.
import { type ToolElicitation, type ToolError, toolElicitation, toolError } from '@lugos/core'
import { isRecord } from './card.ts'

/** A failed tool call, as a value for the model. */
export const failed = (message: string): ToolError => toolError('tool_failed', message)

/** The one flat form that holds free text (ADR 0011, section 9). */
const FORM = {
  type: 'object',
  properties: { reply: { type: 'string', title: 'Reply' } },
  required: ['reply'],
}

const partsOf = (holder: unknown): readonly unknown[] =>
  isRecord(holder) && Array.isArray(holder.parts) ? holder.parts : []

const textOf = (parts: readonly unknown[]): string =>
  parts
    .flatMap((part) => (isRecord(part) && typeof part.text === 'string' ? [part.text] : []))
    .join('\n')

/** The decoded size of base64 text, without decoding it. */
const byteCount = (base64: string): number =>
  Math.floor((base64.replace(/[=\s]/g, '').length * 3) / 4)

const stringField = (record: Readonly<Record<string, unknown>>, key: string) =>
  typeof record[key] === 'string' ? { [key]: record[key] } : {}

/** What the model receives from a reply (ADR 0011, section 8); `taskId` and `contextId` for a task. */
export type ReplyValue = {
  readonly text: string
  readonly data?: readonly unknown[]
  readonly files?: readonly Readonly<Record<string, unknown>>[]
  readonly taskId?: string
  readonly contextId?: string
}

/** The parts as the model reads them: text joined, data values, files by reference or size. */
function valueFrom(parts: readonly unknown[]): ReplyValue {
  const data: unknown[] = []
  const files: Readonly<Record<string, unknown>>[] = []
  for (const part of parts) {
    if (!isRecord(part)) continue
    if ('data' in part) data.push(part.data)
    const about = { ...stringField(part, 'filename'), ...stringField(part, 'mediaType') }
    if (typeof part.url === 'string') files.push({ url: part.url, ...about })
    else if (typeof part.raw === 'string') files.push({ ...about, bytes: byteCount(part.raw) })
  }
  return {
    text: textOf(parts),
    ...(data.length > 0 && { data }),
    ...(files.length > 0 && { files }),
  }
}

/** A direct `Message` reply, as its JSON: its parts are the value. */
export const messageValue = (message: unknown): ReplyValue => valueFrom(partsOf(message))

/** Where the tool call is: its name, and the round of the message just sent. */
export type Round = { readonly name: string; readonly round: number; readonly maxRounds: number }

/** A `Task` reply, as its JSON: a value, an ask, or a failure naming its state. */
export function taskOutcome(
  task: unknown,
  { name, round, maxRounds }: Round,
): ReplyValue | ToolElicitation | ToolError {
  const record = isRecord(task) ? task : {}
  const taskId = typeof record.id === 'string' ? record.id : ''
  const contextId = typeof record.contextId === 'string' ? record.contextId : ''
  const status = isRecord(record.status) ? record.status : {}
  const state = typeof status.state === 'string' ? status.state : 'TASK_STATE_UNSPECIFIED'
  const said = partsOf(status.message)
  if (state === 'TASK_STATE_COMPLETED') {
    const artifacts = Array.isArray(record.artifacts) ? record.artifacts.flatMap(partsOf) : []
    return { ...valueFrom(artifacts.length > 0 ? artifacts : said), taskId, contextId }
  }
  if (state === 'TASK_STATE_INPUT_REQUIRED') {
    if (round + 1 > maxRounds) {
      return failed(`the remote agent ${name} asked for input more than ${maxRounds} times`)
    }
    const message = textOf(said) || `The remote agent ${name} needs more input.`
    return toolElicitation(
      { message, requestedSchema: FORM },
      { taskId, contextId, round: round + 1 },
    )
  }
  const text = textOf(said)
  return failed(`the remote task ${taskId} is in ${state}${text === '' ? '' : `: ${text}`}`)
}
