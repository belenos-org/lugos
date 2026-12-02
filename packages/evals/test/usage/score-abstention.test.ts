// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check that the agent says "I do not know" exactly when it should.
// The guide scores abstention among other scorers (docs/guides/evals.md, "A complete program");
// this file shows every outcome of abstainedCorrectly, the unlabelled case included, and an
// abstention read from the run's events rather than from a fixed refusal text.
import { type AgentEvent, defineAgent } from '@lugos/core'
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

  it('given a retrieval agent whose search tool reports abstain: true when it finds nothing, when abstained reads the run events, then the score follows what the tool found, whatever the wording of the answer', async () => {
    // More robust than matching a refusal text: the citation shape `{ abstain, passages }` says
    // whether retrieval found anything, and the scorer receives every event of the run.
    const searchFoundNothing = ({ events }: ScoredRun): boolean =>
      events.some(
        (event) =>
          event.type === 'tool.result' &&
          event.result.name === 'search' &&
          typeof event.result.output === 'object' &&
          event.result.output !== null &&
          'abstain' in event.result.output &&
          event.result.output.abstain === true,
      )
    const recorded = (abstain: boolean, answer: string): AgentEvent[] => [
      { type: 'run.started', runId: 'run-1', agent: 'help-desk' },
      {
        type: 'tool.result',
        result: {
          callId: 'call-1',
          name: 'search',
          kind: 'value',
          output: { abstain, passages: [] },
        },
      },
      { type: 'run.finished', stopReason: 'end', output: answer },
    ]
    const runs: Record<string, AgentEvent[]> = {
      'office-cat': recorded(true, 'Sorry, nothing on that.'),
      'refund-delay': recorded(true, 'Within 14 days.'),
    }

    const report = await runGoldenSet({
      cases: [
        { id: 'office-cat', shouldAbstain: true },
        { id: 'refund-delay', shouldAbstain: false },
      ],
      run: (testCase) => runs[testCase.id] ?? [],
      scorers: [abstainedCorrectly({ abstained: searchFoundNothing })],
    })

    expect(report.results).toEqual([
      { caseId: 'office-cat', scores: { abstainedCorrectly: { score: 1 } } },
      { caseId: 'refund-delay', scores: { abstainedCorrectly: { score: 0 } } },
    ])
  })
})
