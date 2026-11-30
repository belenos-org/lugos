// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Test doubles of lugos ports for the rag tests: an embedder that records its calls, a vector
// port that records its writes, a vector port that ignores filters, and agent-run helpers.
import type {
  AgentEvent,
  EmbeddingPort,
  Filter,
  ModelStreamPart,
  ToolResult,
  VectorHit,
  VectorPort,
} from '@lugos/core'
import { hashEmbedder, memoryVectorPort } from '@lugos/testing'

/** A `hashEmbedder` that records the values of each embedding call. */
export function countingEmbedder(dimensions = 64): EmbeddingPort & { calls: string[][] } {
  const inner = hashEmbedder({ dimensions })
  const calls: string[][] = []
  return {
    id: inner.id,
    calls,
    embed(request) {
      calls.push([...request.values])
      return inner.embed(request)
    },
  }
}

type Write =
  | { readonly kind: 'replace'; readonly documentId: string; readonly ids: readonly string[] }
  | { readonly kind: 'delete'; readonly documentId: string }

/** A `memoryVectorPort` that records every write. */
export function recordingVectors(): VectorPort & { writes: Write[] } {
  const inner = memoryVectorPort()
  const writes: Write[] = []
  return {
    writes,
    replaceDocument(document) {
      const ids = document.chunks.map((chunk) => chunk.id)
      writes.push({ kind: 'replace', documentId: document.documentId, ids })
      return inner.replaceDocument(document)
    },
    fingerprint: (documentId) => inner.fingerprint(documentId),
    deleteDocument(documentId) {
      writes.push({ kind: 'delete', documentId })
      return inner.deleteDocument(documentId)
    },
    query: (query) => inner.query(query),
  }
}

/** A vector port that returns all its hits, in their order, whatever the filter and `topK`. It
 * records the filters it receives. */
export function filterIgnoringVectors(
  hits: readonly VectorHit[],
): VectorPort & { filters: Filter[] } {
  const filters: Filter[] = []
  return {
    filters,
    async replaceDocument() {},
    async fingerprint() {
      return undefined
    },
    async deleteDocument() {},
    async query({ filter }) {
      filters.push(filter)
      return hits
    },
  }
}

/** A reply that calls tools with the given JSON input texts. */
export function toolTurn(...inputs: readonly [string, string][]): ModelStreamPart[] {
  return [
    ...inputs.map(
      ([name, input], index): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${index + 1}`,
        name,
        input,
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 10, outputTokens: 5 },
    },
  ]
}

/** A final text reply. */
export function textTurn(text: string): ModelStreamPart[] {
  return [
    { type: 'text-delta', delta: text },
    {
      type: 'finish',
      finishReason: { unified: 'stop' },
      usage: { inputTokens: 10, outputTokens: 2 },
    },
  ]
}

export async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

export const results = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
