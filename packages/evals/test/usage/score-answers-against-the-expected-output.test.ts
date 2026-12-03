// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: score answers against each case's expected output with cheap heuristics, and add one
// score computed over the whole golden set.
import type { AgentEvent } from '@lugos/core'
import {
  checkThresholds,
  defineSummaryScorer,
  type EvalCase,
  embeddingSimilarity,
  exactMatch,
  includes,
  jsonMatch,
  regexMatch,
  runGoldenSet,
  type SummaryInput,
  type SummaryScorer,
} from '@lugos/evals'
import { hashEmbedder } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const cases: readonly EvalCase[] = [
  { id: 'refunds', expected: { output: 'within 14 days' } },
  { id: 'order', expected: { output: { status: 'shipped', updatedAt: '2026-12-01' } } },
  { id: 'chitchat' },
]
const outputs: Record<string, unknown> = {
  refunds: 'Refunds are paid within 14 days.',
  order: '{"status":"shipped","updatedAt":"2026-12-03"}',
  chitchat: 'Hello!',
}
function* recorded(testCase: EvalCase): Iterable<AgentEvent> {
  yield { type: 'run.started', runId: `run-${testCase.id}`, agent: 'help-desk' }
  yield { type: 'run.finished', stopReason: 'end', output: outputs[testCase.id] }
}

describe('score answers against the expected output', () => {
  it('given cases with an expected text, an expected object and none, when the heuristic scorers run, then each scores what it compares and a case without an expected output is not scored', async () => {
    const report = await runGoldenSet({
      cases,
      run: recorded,
      scorers: [
        exactMatch(),
        includes(),
        // A timestamp changes on every run: leave it out of the comparison.
        jsonMatch({ ignore: ['updatedAt'] }),
        { ...regexMatch(), name: 'shape' },
        embeddingSimilarity({ embedder: hashEmbedder({ dimensions: 64 }) }),
      ],
    })

    const [refunds, order, chitchat] = report.results
    expect(refunds?.scores).toMatchObject({
      // Not the same text, but it contains the expected one, which also matches as a pattern.
      exactMatch: { score: 0 },
      includes: { score: 1 },
      jsonMatch: { score: 0 },
      shape: { score: 1 },
    })
    expect(order?.scores).toMatchObject({ exactMatch: { score: 0 }, jsonMatch: { score: 1 } })
    expect(chitchat?.scores.exactMatch).toMatchObject({ code: 'not_applicable' })
    const similarity = refunds?.scores.embeddingSimilarity
    expect(similarity && 'score' in similarity && similarity.score).toBeGreaterThan(0.5)
  })

  it('given a summary scorer counting the cases whose answer cites a number, when the golden set runs, then its score is in report.summaries and can gate CI like any scorer', async () => {
    const citesNumber: SummaryScorer = defineSummaryScorer({
      name: 'citesNumber',
      score: (runs: readonly SummaryInput[]) => ({
        score: runs.filter(({ result }) => /\d/.test(String(result.output))).length / runs.length,
      }),
    })

    const report = await runGoldenSet({
      cases,
      run: recorded,
      scorers: [exactMatch()],
      summaryScorers: [citesNumber],
    })

    expect(report.summaries).toEqual({ citesNumber: { score: 2 / 3 } })
    expect(checkThresholds(report, { citesNumber: 0.5 })).toEqual([
      { scorer: 'citesNumber', minimum: 0.5, mean: 2 / 3, passed: true },
    ])
  })
})
