// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: grade free-text answers with a judge model of your choice, check the judge against human
// labels before trusting it, and see what happens when the judge answers badly.
import type { AgentEvent } from '@lugos/core'
import {
  type Agreement,
  agreement,
  type EvalCase,
  type JudgeOptions,
  type JudgeScale,
  judgeScorer,
  type LabelPair,
  runGoldenSet,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

type Question = EvalCase & { readonly input: string }

const cases: readonly Question[] = [
  { id: 'refund-delay', input: 'When are refunds paid?', expected: { output: 'Within 14 days.' } },
  { id: 'opening-hours', input: 'When do you open?', expected: { output: 'At 9.' } },
]

// The answers of the agent under test, as recorded events.
const answers: Record<string, string> = {
  'refund-delay': 'You get your money back within two weeks.',
  'opening-hours': 'We open at 10.',
}
function* recorded(testCase: Question): Iterable<AgentEvent> {
  yield { type: 'run.started', runId: `run-${testCase.id}`, agent: 'help-desk' }
  yield { type: 'run.finished', stopReason: 'end', output: answers[testCase.id] }
}

// The judge's model is the application's own adapter; here a scripted one, offline. The judge
// answers JSON in a schema lugos fixes: its reasoning first, then its verdict.
const judgeModel = fakeModel([
  [
    { type: 'text-delta', delta: '{"reasoning":"Two weeks is 14 days.","label":"correct"}' },
    {
      type: 'finish',
      finishReason: { unified: 'stop' },
      usage: { inputTokens: 80, outputTokens: 12 },
    },
  ],
  [
    { type: 'text-delta', delta: '{"reasoning":"10 is not 9.","label":"wrong"}' },
    {
      type: 'finish',
      finishReason: { unified: 'stop' },
      usage: { inputTokens: 78, outputTokens: 10 },
    },
  ],
])

// Rubric, model, budget and scale are the application's choices: lugos has no default judge.
const judge: JudgeOptions = {
  name: 'correctness',
  model: judgeModel,
  rubric: 'Say whether the answer states the same fact as the expected answer.',
  budget: { maxSteps: 1, maxOutputTokens: 200 },
  clock: fixedClock(0),
  ids: sequentialIds('judge'),
}
const scale: JudgeScale = { kind: 'labels', labels: { correct: 1, wrong: 0 } }

describe('grade answers with a judge model', () => {
  it('given a judge scorer with a rubric and labels, when the golden set runs, then each case gets the label score, the judge reasoning as explanation and the judge usage', async () => {
    const report = await runGoldenSet({
      cases,
      run: recorded,
      scorers: [judgeScorer<Question>({ ...judge, scale })],
    })

    expect(report.results.map((result) => result.scores.correctness)).toEqual([
      {
        score: 1,
        label: 'correct',
        explanation: 'Two weeks is 14 days.',
        usage: { inputTokens: 80, outputTokens: 12 },
      },
      {
        score: 0,
        label: 'wrong',
        explanation: '10 is not 9.',
        usage: { inputTokens: 78, outputTokens: 10 },
      },
    ])
    // The judged material reaches the judge only as data in its user message.
    const [request] = judgeModel.requests
    expect(request?.messages[0]).toEqual({ role: 'system', content: judge.rubric })
    expect(JSON.stringify(request?.messages[1])).toContain('two weeks')
  })

  it('given a judge whose reply is not in the schema, when a case is scored, then the case is not scored with code output_invalid, never 0', async () => {
    const report = await runGoldenSet({
      cases: cases.slice(0, 1),
      run: recorded,
      scorers: [
        judgeScorer<Question>({
          ...judge,
          model: fakeModel([
            [
              { type: 'text-delta', delta: 'Looks correct to me.' },
              { type: 'finish', finishReason: { unified: 'stop' } },
            ],
          ]),
          scale,
        }),
      ],
    })

    expect(report.results[0]?.scores.correctness).toMatchObject({ code: 'output_invalid' })
    expect(report.scorers.correctness).toEqual({ mean: null, scored: 0, notScored: 1 })
  })

  it('given labels from the judge and from a human reviewer on the same items, when agreement runs, then it gives the observed agreement and Cohen kappa', () => {
    const pairs: readonly LabelPair[] = [
      { id: 'q1', judge: 'correct', human: 'correct' },
      { id: 'q2', judge: 'correct', human: 'wrong' },
      { id: 'q3', judge: 'wrong', human: 'wrong' },
      { id: 'q4', judge: 'wrong', human: 'wrong' },
    ]

    const result: Agreement = agreement(pairs)

    // 3 of 4 agree; chance agreement is 0.5 × 0.25 + 0.5 × 0.75 = 0.5, so kappa = 0.5.
    expect(result).toEqual({ agreement: 0.75, kappa: 0.5 })
  })
})
