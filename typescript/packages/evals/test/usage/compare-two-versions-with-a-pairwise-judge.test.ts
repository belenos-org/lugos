// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: decide whether a new version of an agent answers better than the current one, with a
// judge that sees both answers in both orders, so that it cannot favour a position.
import type { AgentEvent } from '@lugos/core'
import {
  type EvalCase,
  type PairwiseCompare,
  type PairwiseResult,
  type PairwiseVerdict,
  pairwiseJudge,
  pairwiseScorer,
  runGoldenSet,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

// Each case keeps the current version's answer as its baseline.
type Question = EvalCase & { readonly input: string; readonly baseline?: string }

const verdict = (value: 'first' | 'second' | 'tie') => [
  {
    type: 'text-delta' as const,
    delta: JSON.stringify({ reasoning: 'Compared.', verdict: value }),
  },
  { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
]

const judgeWith = (script: ReturnType<typeof verdict>[]): PairwiseCompare =>
  pairwiseJudge({
    name: 'preference',
    model: fakeModel(script),
    rubric: 'Prefer the answer that is correct and shorter.',
    budget: { maxSteps: 1 },
    clock: fixedClock(0),
    ids: sequentialIds('judge'),
  })

describe('compare two versions with a pairwise judge', () => {
  it('given a judge that prefers the candidate in both orders, when compare runs, then the verdict is candidate; when the orders disagree, it is a tie', async () => {
    const pair = {
      input: 'When are refunds paid?',
      baseline: 'Soon.',
      candidate: 'Within 14 days.',
    }

    // The first run shows the baseline first, the second shows the candidate first.
    const agreeing: PairwiseResult = await judgeWith([verdict('second'), verdict('first')])(pair)
    const positional = await judgeWith([verdict('first'), verdict('first')])(pair)

    const candidate: PairwiseVerdict = 'candidate'
    expect(agreeing).toEqual({ verdict: candidate, raw: ['candidate', 'candidate'] })
    // A judge that always picks whatever comes first prefers neither answer.
    expect(positional).toEqual({ verdict: 'tie', raw: ['baseline', 'candidate'] })
  })

  it('given a golden set whose cases hold the current answer, when pairwiseScorer scores the new version, then a win scores 1, a tie 0.5, a loss 0, and a case without a baseline is not scored', async () => {
    const cases: readonly Question[] = [
      { id: 'refunds', input: 'When are refunds paid?', baseline: 'Soon.' },
      { id: 'hours', input: 'When do you open?', baseline: 'At 9.' },
      { id: 'new-question', input: 'Do you ship abroad?' },
    ]
    const newVersion: Record<string, string> = {
      refunds: 'Within 14 days.',
      hours: 'At 9.',
      'new-question': 'Yes, within the EU.',
    }
    function* recorded(testCase: Question): Iterable<AgentEvent> {
      yield { type: 'run.started', runId: `run-${testCase.id}`, agent: 'help-desk' }
      yield { type: 'run.finished', stopReason: 'end', output: newVersion[testCase.id] }
    }
    const compare = judgeWith([verdict('second'), verdict('first'), verdict('tie'), verdict('tie')])

    const report = await runGoldenSet({
      cases,
      run: recorded,
      scorers: [pairwiseScorer<Question>(compare, (testCase) => testCase.baseline)],
    })

    expect(report.results.map((result) => result.scores.pairwise)).toEqual([
      { score: 1, label: 'candidate' },
      { score: 0.5, label: 'tie' },
      { notScored: 'case new-question has no baseline', code: 'not_applicable' },
    ])
  })
})
