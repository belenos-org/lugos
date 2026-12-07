// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The checks of a resume that read no store (ADR 0006, section 5, step 3): which answer each
// entry gives, whether the entries name one run, whether the actor is an elicitation's asker,
// and whether an answer contradicts a recorded one. Pure: the plugin reads the records and
// writes the answers.
import type { AguiResumeEntry } from '@lugos/ag-ui'
import type {
  ApprovalAnswer,
  ApprovalRecord,
  ApprovalRequest,
  Elicitation,
  JsonValue,
} from '@lugos/core'
import { checkElicitation } from '@lugos/hitl'

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Narrows to JSON data; a parsed body always passes, so this only types it. */
const isJson = (value: unknown): value is JsonValue =>
  value === null ||
  ['boolean', 'number', 'string'].includes(typeof value) ||
  (Array.isArray(value)
    ? value.every(isJson)
    : isRecord(value) && Object.values(value).every(isJson))

const onlyKeys = (value: object, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key))

/**
 * The answer an entry gives to a request. For an elicitation, a `resolved` payload is MCP's
 * `ElicitResult` with no other key: `{ action: 'accept', content }` whose `content` the form
 * accepts, or `{ action: 'decline' | 'cancel' }`; `cancelled` is the action `cancel`. For any
 * other request, a `resolved` payload is `{ answer: 'approved', input? }` or
 * `{ answer: 'denied', reason? }` with no other key, and `cancelled` is denied with the reason
 * `cancelled`. Anything else gives `undefined`.
 */
export function answerOf(
  entry: AguiResumeEntry,
  elicitation?: Elicitation,
): ApprovalAnswer | undefined {
  const { payload } = entry
  if (elicitation !== undefined) {
    if (entry.status === 'cancelled') return { answer: 'denied', action: 'cancel' }
    if (!isRecord(payload)) return undefined
    const { action, content } = payload
    if (action === 'accept' && onlyKeys(payload, ['action', 'content']) && isJson(content)) {
      const issues = checkElicitation(elicitation.requestedSchema, content)
      return issues.length === 0 ? { answer: 'approved', content } : undefined
    }
    const declined = action === 'decline' || action === 'cancel'
    return declined && onlyKeys(payload, ['action']) ? { answer: 'denied', action } : undefined
  }
  if (entry.status === 'cancelled') return { answer: 'denied', reason: 'cancelled' }
  if (!isRecord(payload)) return undefined
  const { answer, input, reason } = payload
  if (answer === 'approved' && onlyKeys(payload, ['answer', 'input'])) {
    if (input === undefined) return { answer }
    return isJson(input) ? { answer, input } : undefined
  }
  if (answer === 'denied' && onlyKeys(payload, ['answer', 'reason'])) {
    if (reason === undefined) return { answer }
    return typeof reason === 'string' ? { answer, reason } : undefined
  }
  return undefined
}

/** Deep equality of JSON data, whatever the key order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]))
  }
  if (isRecord(a)) {
    if (!isRecord(b)) return false
    const keys = Object.keys(a)
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
    )
  }
  return a === b
}

/**
 * Whether `answer` by `actor` differs from the answer recorded on `record`, by the same rule as
 * `@lugos/hitl`: the status, the actor, the action, the edited input and the content. Pending
 * and expired records hold no answer.
 */
function contradicts(record: ApprovalRecord, answer: ApprovalAnswer, actor: string): boolean {
  if (record.status === 'pending' || record.status === 'expired') return false
  const denied = answer.answer === 'denied'
  const input = denied ? undefined : answer.input
  const content = denied ? undefined : answer.content
  const status = denied ? 'denied' : input === undefined ? 'approved' : 'edited'
  const action = denied ? answer.action : content === undefined ? undefined : 'accept'
  return (
    record.status !== status ||
    record.answeredBy !== actor ||
    record.action !== action ||
    !sameJson(record.editedInput, input) ||
    !sameJson(record.content, content)
  )
}

/** One answer to write: the request and what it answers. */
export type PlannedAnswer = {
  readonly record: ApprovalRecord
  readonly answer: ApprovalAnswer
}

/**
 * Checks the entries against the records read for them, in order: an unknown request gives 404;
 * a repeated request, requests of two runs, an invalid payload or an `input` on an
 * unknown-outcome request (a retry under the same idempotency key) give 400; an elicitation
 * answered by anyone but its assignees (its asker) gives 403; an answer that contradicts a
 * recorded one gives 409. Otherwise, the run to resume and the answers to write.
 */
export function planResume(
  entries: readonly AguiResumeEntry[],
  records: readonly (ApprovalRecord | undefined)[],
  actor: string,
):
  | { readonly status: 400 | 403 | 404 | 409 }
  | { readonly runId: string; readonly answers: readonly PlannedAnswer[] } {
  const known = records.filter((record) => record !== undefined)
  if (known.length < entries.length) return { status: 404 }
  const runIds = new Set(known.map((record) => record.runId))
  const ids = new Set(known.map((record) => record.requestId))
  const [runId] = runIds
  if (runIds.size !== 1 || ids.size !== known.length || runId === undefined) return { status: 400 }
  const answers: PlannedAnswer[] = []
  for (const [index, record] of known.entries()) {
    const entry = entries[index]
    const answer = entry && answerOf(entry, record.elicitation)
    if (answer === undefined) return { status: 400 }
    if (record.outcomeUnknown && answer.answer === 'approved' && answer.input !== undefined) {
      return { status: 400 }
    }
    answers.push({ record, answer })
  }
  if (known.some((record) => record.elicitation && !record.assignees.includes(actor))) {
    return { status: 403 }
  }
  if (answers.some(({ record, answer }) => contradicts(record, answer, actor))) {
    return { status: 409 }
  }
  return { runId, answers }
}

/**
 * The request a pending record was recorded from, as an AG-UI interrupt lists it, with its kind:
 * an elicitation keeps its question, an unknown-outcome request its idempotency key.
 */
export function requestOf(record: ApprovalRecord): ApprovalRequest {
  const { requestId, requestReason, callId, toolName, input, effect, elicitation, outcomeUnknown } =
    record
  return {
    requestId,
    reason: requestReason ?? '',
    ...(callId !== undefined &&
      toolName !== undefined && {
        call: { callId, name: toolName, input: JSON.stringify(input ?? null) },
      }),
    ...(effect !== undefined && { effect }),
    ...(elicitation !== undefined && { elicitation }),
    ...(outcomeUnknown !== undefined && { outcomeUnknown }),
  }
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0')

/**
 * Milliseconds since the Unix epoch in ISO 8601 UTC, as `toISOString` writes them for years 0 to
 * 9999. Computed by hand (days to civil date) so that this layer reads no ambient time.
 */
export function isoTime(ms: number): string {
  const days = Math.floor(ms / 86_400_000)
  const inDay = ms - days * 86_400_000
  const z = days + 719_468
  const era = Math.floor(z / 146_097)
  const doe = z - era * 146_097
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  )
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1
  const month = mp < 10 ? mp + 3 : mp - 9
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0)
  const time = [3_600_000, 60_000, 1000].map((unit, i, all) =>
    pad(Math.floor((inDay % (all[i - 1] ?? 86_400_000)) / unit)),
  )
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}T${time.join(':')}.${pad(inDay % 1000, 3)}Z`
}
