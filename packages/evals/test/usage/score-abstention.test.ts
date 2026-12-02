// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check that the agent says "I do not know" exactly when it should.
// The guide scores abstention among other scorers (docs/guides/evals.md, "A complete program");
// this file shows every outcome of abstainedCorrectly, the unlabelled case included.
import { defineAgent } from '@lugos/core'
import { abstainedCorrectly, type EvalCase, runGoldenSet, type ScoredRun } from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

type Question = EvalCase & { readonly reply: string }

const ABSTENTION = 'I do not know.'

// What abstaining means is the application's decision: here, the agent's exact refusal text.
const abstained = (run: ScoredRun): boolean => run.result.output === ABSTENTION

const answerWith = (testCase: Question) =>
  defineAgent({
    name: 'help-desk',
    model: fakeModel([
      [
        { type: 'text-delta', delta: testCase.reply },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 20, outputTokens: 4 },
        },
      ],
    ]),
    budget: { maxSteps: 2 },
    clock: fixedClock(0),
    ids: sequentialIds(testCase.id),
  }).run(testCase.id)

describe('score abstention', () => {
  it('FR-SC1: given cases labelled to abstain or answer, observed runs and a caller abstained accessor, when abstainedCorrectly scores them, then matching cases score 1, others 0 and an unlabelled case is not scored', async () => {
    const cases: readonly Question[] = [
      { id: 'abstains-rightly', shouldAbstain: true, reply: ABSTENTION },
      { id: 'answers-rightly', shouldAbstain: false, reply: 'Within 14 days.' },
      { id: 'answers-wrongly', shouldAbstain: true, reply: 'The cat is grey.' },
      { id: 'abstains-wrongly', shouldAbstain: false, reply: ABSTENTION },
      { id: 'unlabelled', reply: 'Within 14 days.' },
    ]

    const report = await runGoldenSet({
      cases,
      run: answerWith,
      scorers: [abstainedCorrectly({ abstained })],
    })

    expect(report.results.map(({ caseId, scores }) => [caseId, scores.abstainedCorrectly])).toEqual(
      [
        ['abstains-rightly', { score: 1 }],
        ['answers-rightly', { score: 1 }],
        ['answers-wrongly', { score: 0 }],
        ['abstains-wrongly', { score: 0 }],
        ['unlabelled', { notScored: 'case unlabelled has no shouldAbstain label' }],
      ],
    )
    expect(report.scorers.abstainedCorrectly).toEqual({ mean: 0.5, scored: 4, notScored: 1 })
  })
})
