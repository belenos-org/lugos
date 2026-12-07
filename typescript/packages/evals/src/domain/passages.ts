// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Reads retrieved passages from `tool.result` events through the citation shape
// `{ abstain, passages }` (ADR 0004, section 3), so that evals needs no edge to rag.
import type { AgentEvent, JsonValue } from '@lugos/core'

/** A retrieved passage, as the retrieval tool returns it. */
export type Passage = {
  readonly id: string
  readonly documentId: string
  readonly content: string
  readonly similarity: number
  readonly source: { readonly [key: string]: JsonValue }
}

/** The passages a run retrieved, or why they cannot be known. */
export type Retrieved = { readonly passages: readonly Passage[] } | { readonly notScored: string }

type JsonObject = { readonly [key: string]: JsonValue }

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function toPassage(value: JsonValue): Passage | undefined {
  if (!isObject(value)) return undefined
  const { id, documentId, content, similarity, source } = value
  return typeof id === 'string' &&
    typeof documentId === 'string' &&
    typeof content === 'string' &&
    typeof similarity === 'number' &&
    isObject(source)
    ? { id, documentId, content, similarity, source }
    : undefined
}

/** An edited result `{ editedInput, output }` carries the tool's output in `output`. */
const unwrapEdited = (output: JsonValue): JsonValue =>
  isObject(output) && 'editedInput' in output && output.output !== undefined
    ? output.output
    : output

/**
 * Collects the passages of every value result of `tool`, or of any tool whose result has the
 * citation shape when `tool` is not given. A truncated result, which may hide a passage, or a
 * malformed passage makes the passages unknown, so that a hidden passage can never pass.
 */
export function retrievedPassages(events: readonly AgentEvent[], tool?: string): Retrieved {
  const passages: Passage[] = []
  for (const event of events) {
    if (event.type !== 'tool.result' || event.result.kind !== 'value') continue
    if (tool !== undefined && event.result.name !== tool) continue
    const output = unwrapEdited(event.result.output)
    if (!isObject(output)) continue
    if (output.truncated === true) {
      return { notScored: `the result of tool ${event.result.name} was truncated` }
    }
    const list = output.passages
    if (typeof output.abstain !== 'boolean' || !Array.isArray(list)) continue
    for (const item of list) {
      const passage = toPassage(item)
      if (passage === undefined) return { notScored: 'a retrieved passage is malformed' }
      passages.push(passage)
    }
  }
  return { passages }
}
