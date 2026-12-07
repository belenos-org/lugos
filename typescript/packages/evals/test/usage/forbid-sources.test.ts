// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: prove that a run never retrieves or cites a passage it must not see (drafts, another
// tenant's documents). The guide forbids another workspace's documents with a predicate over a
// live retrieval (docs/guides/evals.md, "A complete program"); this file shows both forms of
// `forbidden`, edited and truncated retrieval results, on recorded runs.
import { type AgentEvent, type JsonValue, LugosConfigError, resultFromEvents } from '@lugos/core'
import { type Forbidden, noForbiddenSource, type Passage } from '@lugos/evals'
import { describe, expect, it } from 'vitest'

const passage = (id: string, status: 'published' | 'draft' = 'published'): Passage => ({
  id,
  documentId: id.split('#')[0] ?? id,
  content: `Content of ${id}.`,
  similarity: 0.8,
  source: { status },
})

const toolResult = (name: string, output: JsonValue): AgentEvent => ({
  type: 'tool.result',
  result: { callId: `call-${name}`, name, kind: 'value', output },
})
const search = (output: JsonValue) => toolResult('search', output)
const found = (...passages: Passage[]) => search({ abstain: passages.length === 0, passages })

// The application decides how an answer cites: here, `[passage id]` in its text.
const citedInText = (result: { readonly output?: unknown }) =>
  typeof result.output === 'string'
    ? [...result.output.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '')
    : []

const recordedRun = (events: readonly AgentEvent[], answer = 'An answer.') => {
  const all: AgentEvent[] = [
    { type: 'run.started', runId: 'run-1', agent: 'help-desk' },
    ...events,
    { type: 'run.finished', stopReason: 'end', output: answer },
  ]
  return { case: { id: 'q1' }, events: all, result: resultFromEvents(all) }
}

describe('forbid sources', () => {
  it('FR-SC3: given a run that retrieved a forbidden passage, one with an edited retrieval result and one with a truncated retrieval result, when noForbiddenSource scores them, then the first scores 0, the edited one is unwrapped and scored, the truncated one is not scored and a run without forbidden passages scores 1', async () => {
    // A predicate on each retrieved passage: drafts must never reach the agent.
    const drafts: Forbidden = (retrieved) => retrieved.source.status === 'draft'
    const scorer = noForbiddenSource({ forbidden: drafts, tool: 'search' })

    const forbidden = recordedRun([found(passage('refunds#0'), passage('pricing#0', 'draft'))])
    // A tool call whose input a reviewer edited before it ran: `{ editedInput, output }`.
    const edited = recordedRun([
      search({
        editedInput: { query: 'drafts too' },
        output: { abstain: false, passages: [passage('pricing#1', 'draft')] },
      }),
    ])
    // A result cut by a size limit may hide a draft, so the run cannot pass.
    const truncated = recordedRun([
      search({ truncated: true, originalBytes: 90_000, preview: '{"abstain":false' }),
    ])
    const clean = recordedRun([found(passage('refunds#0'), passage('hours#2'))])

    expect(scorer.name).toBe('noForbiddenSource')
    expect(await scorer.score(forbidden)).toEqual({ score: 0 })
    expect(await scorer.score(edited)).toEqual({ score: 0 })
    expect(await scorer.score(truncated)).toEqual({
      notScored: 'the result of tool search was truncated',
    })
    expect(await scorer.score(clean)).toEqual({ score: 1 })
  })

  it('given a list of forbidden passage ids and a cited accessor, when a run retrieves or cites one of them, then it scores 0, and a run that retrieved nothing scores 1', async () => {
    const forbidden: Forbidden = ['pricing#0']
    const scorer = noForbiddenSource({ forbidden, cited: citedInText })

    expect(await scorer.score(recordedRun([found(passage('pricing#0'))]))).toEqual({ score: 0 })
    // Cited from memory without being retrieved: the cited id alone is enough to fail.
    expect(
      await scorer.score(recordedRun([found(passage('refunds#0'))], 'See [pricing#0].')),
    ).toEqual({ score: 0 })
    expect(
      await scorer.score(recordedRun([found(passage('refunds#0'))], 'See [refunds#0].')),
    ).toEqual({ score: 1 })
    expect(await scorer.score(recordedRun([]))).toEqual({ score: 1 })
  })

  it('given a predicate and a cited accessor, when noForbiddenSource is defined, then it throws LugosConfigError (lugos-qo5): a predicate judges retrieved passages only, and to forbid citations too the ids are listed', async () => {
    const drafts: Forbidden = (retrieved) => retrieved.source.status === 'draft'
    // A cited id alone is not a Passage, so a predicate could never judge it: the combination
    // would ignore `cited`, and is refused rather than silently weaker than it reads.
    expect(() => noForbiddenSource({ forbidden: drafts, cited: citedInText })).toThrow(
      LugosConfigError,
    )
    expect(() => noForbiddenSource({ forbidden: drafts, cited: citedInText })).toThrow(
      'noForbiddenSource: cited is checked against a list of forbidden ids, not a predicate',
    )
    // To forbid citations too, list the ids: the list form checks retrieved and cited ids.
    const byId = noForbiddenSource({ forbidden: ['pricing#0'], cited: citedInText })
    expect(
      await byId.score(recordedRun([found(passage('refunds#0'))], 'See [pricing#0].')),
    ).toEqual({ score: 0 })
  })

  it('given the retrieval tool named, when another tool returns a draft or a truncated result, then only the named tool counts and the run is scored', async () => {
    const drafts: Forbidden = (retrieved) => retrieved.source.status === 'draft'
    const scorer = noForbiddenSource({ forbidden: drafts, tool: 'search' })
    const run = recordedRun([
      found(passage('refunds#0')),
      toolResult('crm', { abstain: false, passages: [passage('pricing#0', 'draft')] }),
      toolResult('crm', { truncated: true, originalBytes: 90_000, preview: '' }),
    ])

    expect(await scorer.score(run)).toEqual({ score: 1 })
    // Without `tool`, every result in the citation shape counts, and a truncated one makes the run not scored.
    expect(await noForbiddenSource({ forbidden: drafts }).score(run)).toEqual({
      notScored: 'the result of tool crm was truncated',
    })
  })
})
