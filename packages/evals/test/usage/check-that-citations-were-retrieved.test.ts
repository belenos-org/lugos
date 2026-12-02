// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check that the passages an answer cites were really retrieved during that run.
// The README's minimal example and the guide run citationsInContext inside a golden set over a
// live agent (docs/guides/evals.md, "A complete program"); this file scores recorded runs to show
// which tool results count as retrieval and when a run cannot be scored.
import { type AgentEvent, type JsonValue, type RunResult, resultFromEvents } from '@lugos/core'
import { type CitedAccessor, citationsInContext, type Passage } from '@lugos/evals'
import { describe, expect, it } from 'vitest'

// The application decides how an answer cites: here, `[passage id]` in its text.
const citedInText: CitedAccessor = (result: RunResult) =>
  typeof result.output === 'string'
    ? [...result.output.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '')
    : []

// A passage in the citation shape that retrieval tools return (`@lugos/rag` returns this shape).
const passage = (id: string): Passage => ({
  id,
  documentId: id.split('#')[0] ?? id,
  content: `Content of ${id}.`,
  similarity: 0.8,
  source: { title: id },
})

// A recorded `tool.result` event: what the scorer reads to learn what was retrieved.
const toolResult = (
  name: string,
  output: JsonValue,
  kind: 'value' | 'error' = 'value',
): AgentEvent => ({
  type: 'tool.result',
  result: { callId: `call-${name}`, name, kind, output },
})
const search = (...found: Passage[]) =>
  toolResult('search', { abstain: found.length === 0, passages: found })

// The events of one run, as the application logged them, ending with the answer.
const recordedRun = (events: readonly AgentEvent[], answer: string) => {
  const all: AgentEvent[] = [
    { type: 'run.started', runId: 'run-1', agent: 'help-desk' },
    ...events,
    { type: 'run.finished', stopReason: 'end', output: answer },
  ]
  return { case: { id: 'q1' }, events: all, result: resultFromEvents(all) }
}

describe('check that citations were retrieved', () => {
  it('FR-SC2: given a run that cites retrieved and unretrieved passage ids read by a caller cited accessor, when citationsInContext scores it, then the score is the share of cited ids retrieved in that run and an answer without citations is not scored', async () => {
    const scorer = citationsInContext({ cited: citedInText, tool: 'search' })
    const retrieved = [search(passage('refunds#0'), passage('refunds#1'), passage('hours#0'))]

    // Four distinct ids cited, two of them retrieved; citing refunds#0 twice does not count twice.
    const citing = recordedRun(
      retrieved,
      'Yes [refunds#0] [refunds#0], since [hours#0], see [cat#4] and [hr#1].',
    )
    // The most common run: it retrieved three passages and cites one of them. Retrieving more
    // than the answer cites does not lower the score.
    const focused = recordedRun(retrieved, 'Within 14 days [refunds#1].')
    const silent = recordedRun(retrieved, 'Yes.')

    expect(scorer.name).toBe('citationsInContext')
    expect(await scorer.score(citing)).toEqual({ score: 0.5 })
    expect(await scorer.score(focused)).toEqual({ score: 1 })
    expect(await scorer.score(silent)).toEqual({ notScored: 'the answer cites no passage' })
  })

  it('given the retrieval tool named, when other tools, error results and plain-text results are in the run, then only the value results of that tool count as retrieved', async () => {
    const scorer = citationsInContext({ cited: citedInText, tool: 'search' })
    const run = recordedRun(
      [
        search(passage('refunds#0')),
        toolResult('crm', { abstain: false, passages: [passage('hours#0')] }),
        // An error result counts for nothing, even when its output has the citation shape.
        toolResult('search', { abstain: false, passages: [passage('hours#0')] }, 'error'),
        toolResult('search', 'plain text'),
      ],
      'See [refunds#0] and [hours#0].',
    )

    expect(await scorer.score(run)).toEqual({ score: 0.5 })
  })

  it('given no tool named, when two tools return results in the citation shape and a third returns passages without abstain, then the first two count as retrieved and the third does not', async () => {
    const scorer = citationsInContext({ cited: citedInText })
    const run = recordedRun(
      [
        search(passage('refunds#0')),
        toolResult('crm', { abstain: false, passages: [passage('hours#0')] }),
        // Not the citation shape `{ abstain, passages }`: not read as retrieval.
        toolResult('notes', { passages: [passage('cat#4')] }),
      ],
      'See [refunds#0], [hours#0] and [cat#4].',
    )

    expect(await scorer.score(run)).toEqual({ score: 2 / 3 })
  })

  it('given a retrieval result that was truncated or holds a malformed passage, when citationsInContext scores the run, then the run is not scored, since a hidden passage must never pass', async () => {
    const scorer = citationsInContext({ cited: citedInText, tool: 'search' })
    const truncated = recordedRun(
      [
        search(passage('refunds#0')),
        toolResult('search', {
          truncated: true,
          originalBytes: 90_000,
          preview: '{"abstain":false',
        }),
      ],
      'See [refunds#0].',
    )
    const malformed = recordedRun(
      [toolResult('search', { abstain: false, passages: [{ id: 'refunds#0' }] })],
      'See [refunds#0].',
    )
    // A truncated result of another tool hides no retrieval of the named one.
    const otherTruncated = recordedRun(
      [
        search(passage('refunds#0')),
        toolResult('crm', { truncated: true, originalBytes: 9, preview: '' }),
      ],
      'See [refunds#0].',
    )

    expect(await scorer.score(truncated)).toEqual({
      notScored: 'the result of tool search was truncated',
    })
    expect(await scorer.score(malformed)).toEqual({ notScored: 'a retrieved passage is malformed' })
    expect(await scorer.score(otherTruncated)).toEqual({ score: 1 })
  })
})
