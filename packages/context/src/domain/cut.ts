// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Where compaction cuts the planned messages (ADR 0016, section 7). A unit is an assistant
// message with the messages that follow it up to the next one, so a tool call and its results
// always fall on the same side of the cut.
import type { Message } from '@lugos/core'

/** The planned messages split for a summary: the head is summarised, the tail kept. */
export type Cut = {
  readonly system: readonly Message[]
  readonly head: readonly Message[]
  readonly tail: readonly Message[]
}

/** An assistant message without its provider data; any other message unchanged. */
const withoutProviderData = (message: Message): Message =>
  message.role === 'assistant'
    ? {
        role: 'assistant',
        content: message.content.filter((part) => part.type !== 'provider-data'),
      }
    : message

/**
 * The head holds the first `floor((S − keepSteps) / chunkSteps) × chunkSteps` of the `S` units
 * and every non-system message before them; the tail, the rest without provider data. Undefined
 * when the head holds no unit.
 */
export function cut(
  messages: readonly Message[],
  keepSteps: number,
  chunkSteps: number,
): Cut | undefined {
  const starts = messages.flatMap((message, index) => (message.role === 'assistant' ? [index] : []))
  const units = Math.floor((starts.length - keepSteps) / chunkSteps) * chunkSteps
  const end = starts[units]
  if (units <= 0 || end === undefined) return undefined
  const before = messages.slice(0, end)
  return {
    system: before.filter((message) => message.role === 'system'),
    head: before.filter((message) => message.role !== 'system'),
    tail: messages.slice(end).map(withoutProviderData),
  }
}
