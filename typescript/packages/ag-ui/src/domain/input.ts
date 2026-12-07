// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos's own structural check of a `RunAgentInput` body (ADR 0006, section 4): only what the
// handler relies on is checked, and unknown keys are kept for forward compatibility.

/** A client message: an object with a string `role`; the rest is untrusted and unchecked. */
export type AguiMessage = { readonly role: string; readonly [key: string]: unknown }

/** One answer to an interrupt, as the client sent it. */
export type AguiResumeEntry = {
  readonly interruptId: string
  readonly status: 'resolved' | 'cancelled'
  readonly payload?: unknown
  readonly [key: string]: unknown
}

/**
 * A `RunAgentInput` body that passed the check: non-empty `threadId` and `runId`, `messages`
 * with a string `role` each, and well-formed `resume` entries. Other keys (`tools`, `context`,
 * `state`, `forwardedProps`, …) are kept unchecked; they never reach the model.
 */
export type AguiRunInput = {
  readonly threadId: string
  readonly runId: string
  readonly messages: readonly AguiMessage[]
  readonly resume?: readonly AguiResumeEntry[]
  readonly [key: string]: unknown
}

function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readMessage(value: unknown): AguiMessage | undefined {
  if (!isRecord(value)) return undefined
  const role = value.role
  return typeof role === 'string' ? { ...value, role } : undefined
}

function readEntry(value: unknown): AguiResumeEntry | undefined {
  if (!isRecord(value)) return undefined
  const { interruptId, status } = value
  if (typeof interruptId !== 'string') return undefined
  return status === 'resolved' || status === 'cancelled'
    ? { ...value, interruptId, status }
    : undefined
}

function readAll<T>(value: unknown, read: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: T[] = []
  for (const item of value) {
    const checked = read(item)
    if (checked === undefined) return undefined
    items.push(checked)
  }
  return items
}

/** The checked body, or `undefined` when `value` is not an acceptable `RunAgentInput`. */
export function readRunInput(value: unknown): AguiRunInput | undefined {
  if (!isRecord(value)) return undefined
  const { threadId, runId } = value
  if (typeof threadId !== 'string' || threadId === '') return undefined
  if (typeof runId !== 'string' || runId === '') return undefined
  const messages = readAll(value.messages, readMessage)
  if (messages === undefined) return undefined
  if (value.resume === undefined) return { ...value, threadId, runId, messages }
  const resume = readAll(value.resume, readEntry)
  return resume === undefined ? undefined : { ...value, threadId, runId, messages, resume }
}
