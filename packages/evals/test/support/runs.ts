// SPDX-License-Identifier: CECILL-C
// Hand-built runs for scorer tests: event lists in the citation shape of ADR 0004, section 3.
import type { AgentEvent, JsonValue, Money, RunResult } from '@lugos/core'
import { resultFromEvents } from '@lugos/core'

/** A passage in the citation shape, with a `status` in its source. */
export function passage(id: string, status = 'published'): JsonValue {
  return {
    id,
    documentId: id.split('#')[0] ?? id,
    content: `Content of ${id}.`,
    similarity: 0.8,
    source: { status },
  }
}

/** A `tool.result` event of the retrieval tool `search` with the given output. */
export function retrieval(output: JsonValue, name = 'search'): AgentEvent {
  return { type: 'tool.result', result: { callId: `call-${name}`, name, kind: 'value', output } }
}

/** A retrieval result that found the given passages. */
export function found(...passages: JsonValue[]): AgentEvent {
  return retrieval({ abstain: passages.length === 0, passages })
}

/** A full run: started, the given events, a usage event with an optional cost, finished. */
export function runOf(
  events: readonly AgentEvent[],
  options: { readonly output?: unknown; readonly cost?: Money } = {},
): { readonly events: readonly AgentEvent[]; readonly result: RunResult } {
  const all: AgentEvent[] = [
    { type: 'run.started', runId: 'run-1', agent: 'answerer' },
    { type: 'step.started', step: 1 },
    ...events,
    options.cost === undefined
      ? { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
      : { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 }, cost: options.cost },
    { type: 'run.finished', stopReason: 'end', output: options.output ?? 'An answer.' },
  ]
  return { events: all, result: resultFromEvents(all) }
}
