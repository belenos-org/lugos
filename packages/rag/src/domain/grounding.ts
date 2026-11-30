// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What the grounding guard decides from (ADR 0006, section 8): the passage ids a run retrieved,
// read from the `tool` parts of its transcript, and the cited ids that are not among them.
import type { JsonValue, Message } from '@lugos/core'

type JsonObject = { readonly [key: string]: JsonValue }

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** An edited result `{ editedInput, output }` carries the tool's output in `output`. */
const unwrapEdited = (output: JsonValue): JsonValue =>
  isObject(output) && 'editedInput' in output && output.output !== undefined
    ? output.output
    : output

/** The ids of the passages of one result, when it has the citation shape `{ abstain, passages }`. */
function passageIds(output: JsonValue): readonly string[] {
  const result = unwrapEdited(output)
  if (!isObject(result) || typeof result.abstain !== 'boolean') return []
  const { passages } = result
  if (!Array.isArray(passages)) return []
  return passages.flatMap((passage) =>
    isObject(passage) && typeof passage.id === 'string' ? [passage.id] : [],
  )
}

/**
 * The ids of the passages that the results of `tool` returned in `messages`. A result without
 * the citation shape, such as a truncated one, an error or a denial, retrieves nothing: a hidden
 * passage can never ground a citation.
 */
export function retrievedIds(messages: readonly Message[], tool: string): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'tool') continue
    for (const part of message.content) {
      if (part.name !== tool) continue
      for (const id of passageIds(part.output)) ids.add(id)
    }
  }
  return ids
}

/** The distinct cited ids that were not retrieved, in the order they are first cited. */
export const ungrounded = (
  cited: readonly string[],
  retrieved: ReadonlySet<string>,
): readonly string[] => [...new Set(cited)].filter((id) => !retrieved.has(id))

/** The default guidance: it names the ungrounded ids, quoted as JSON strings. */
export const groundingFeedback = (ids: readonly string[], tool: string): string =>
  `Your reply cites passage ids that no ${tool} result returned in this run: ${ids.map((id) => JSON.stringify(id)).join(', ')}. Cite only passage ids from an earlier ${tool} result, or abstain.`
