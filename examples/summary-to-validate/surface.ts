// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The approval surface (ADR 0006, sections 6 and 7) and the mapping of its actions. `render`
// is pure: the same record always gives the same surface, and the application, never the model,
// writes the component tree, ids and bindings. The editor edits the summary in a text field
// bound to `/summary`; the Approve and Deny buttons send action events whose context holds the
// `requestId`, so the application maps an action back to a resume entry without any state.
import type { A2uiPayload } from '@lugos/a2ui'
import type { ApprovalAnswer, ApprovalRecord, ApprovalRequest, JsonValue } from '@lugos/core'
import { CATALOG_ID } from './catalog.ts'

/** What the surface shows of an approval record; a stored `ApprovalRecord` is one. */
export type ApprovalView = Pick<ApprovalRecord, 'requestId'> &
  Partial<Pick<ApprovalRecord, 'input' | 'requestReason'>>

/** An A2UI action event as a renderer sends it back: its name and its resolved context. */
export type SurfaceAction = {
  readonly name: string
  readonly context?: { readonly [key: string]: unknown }
}

/** A resume entry answering one request. */
export type ApprovalEntry = {
  readonly interruptId: string
  readonly status: 'resolved'
  readonly payload: ApprovalAnswer
}

export const APPROVE = 'approve'
export const DENY = 'deny'

type Fields = { readonly [key: string]: unknown }
const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The summary the tool call would publish, or an empty text when its input holds none. */
const summaryOf = (input: unknown): string =>
  isRecord(input) && typeof input.summary === 'string' ? input.summary : ''

/**
 * Renders a record into one `createSurface`: the request's reason, a text field bound to
 * `/summary` holding the drafted summary, a text field bound to `/reason` for a denial, and the
 * Approve and Deny buttons. Each button's action context holds the `requestId` and the binding
 * its answer needs.
 */
export function approvalSurface(record: ApprovalView): A2uiPayload {
  const { requestId } = record
  const reason = record.requestReason ?? 'This call needs approval.'
  return {
    a2ui_operations: [
      {
        version: '1.0',
        createSurface: {
          surfaceId: `approval-${requestId}`,
          catalogId: CATALOG_ID,
          components: [
            {
              id: 'root',
              component: 'ApprovalCard',
              children: ['title', 'request_reason', 'summary', 'denial', 'approve', 'deny'],
            },
            { id: 'title', component: 'Text', text: 'Publish this summary?' },
            { id: 'request_reason', component: 'Text', text: reason },
            {
              id: 'summary',
              component: 'TextField',
              label: 'Summary',
              value: { '@path': '/summary' },
            },
            {
              id: 'denial',
              component: 'TextField',
              label: 'Reason for a denial',
              value: { '@path': '/reason' },
            },
            {
              id: 'approve',
              component: 'Button',
              label: 'Approve',
              action: {
                event: { name: APPROVE, context: { requestId, summary: { '@path': '/summary' } } },
              },
            },
            {
              id: 'deny',
              component: 'Button',
              label: 'Deny',
              action: {
                event: { name: DENY, context: { requestId, reason: { '@path': '/reason' } } },
              },
            },
          ],
          dataModel: { summary: summaryOf(record.input), reason: '' },
        },
      },
    ],
  }
}

/** The input of a tool call as JSON, or its text when it does not parse, as a record holds it. */
function parsed(input: string): JsonValue {
  try {
    return JSON.parse(input)
  } catch {
    return input
  }
}

/** The view of a request as it is recorded, so its surface is the one its record renders. */
export function viewOf(request: ApprovalRequest): ApprovalView {
  const { requestId, reason, call } = request
  return call === undefined
    ? { requestId, requestReason: reason }
    : { requestId, requestReason: reason, input: parsed(call.input) }
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined

/**
 * Maps an action from the surface to the resume entry it answers: Approve approves with the
 * edited summary as the tool's input, Deny denies with the editor's reason. The action comes
 * from the client, so anything else (another name, no `requestId`, an empty summary) maps to
 * nothing; the server still checks who answers and what.
 */
export function entryForAction(action: SurfaceAction): ApprovalEntry | undefined {
  const context = action.context ?? {}
  const requestId = text(context.requestId)
  if (requestId === undefined) return undefined
  if (action.name === APPROVE) {
    const summary = text(context.summary)
    return summary === undefined
      ? undefined
      : {
          interruptId: requestId,
          status: 'resolved',
          payload: { answer: 'approved', input: { summary } },
        }
  }
  if (action.name !== DENY) return undefined
  const reason = text(context.reason)
  return {
    interruptId: requestId,
    status: 'resolved',
    payload: reason === undefined ? { answer: 'denied' } : { answer: 'denied', reason },
  }
}
