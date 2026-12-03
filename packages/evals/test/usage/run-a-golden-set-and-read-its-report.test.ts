// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: run every case of a golden set through the agent and read the JSON report.
// The guide runs a golden set over real retrieval (docs/guides/evals.md, "A complete program");
// this file shows how the report counts scored and not-scored cases, and the mistakes it refuses.
import { defineAgent, LugosConfigError } from '@lugos/core'
import {
  type CaseScores,
  defineScorer,
  type EvalCase,
  type GoldenSet,
  type GoldenSetReport,
  runGoldenSet,
  type ScorerSummary,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

// The application's case: an `EvalCase` (an `id`, an optional `shouldAbstain`, an optional
// `expected` output) with its own fields.
type Question = EvalCase & { readonly question: string }

const cases: readonly Question[] = [
  {
    id: 'refund-delay',
    question: 'When are refunds paid?',
    expected: { output: 'Within 14 days.' },
  },
  { id: 'opening-hours', question: 'When do you open?', expected: { output: 'At 9.' } },
  { id: 'office-cat', question: 'Which colour is the office cat?' },
]

// Stands in for the model under test: one scripted reply per case, offline and deterministic.
const replies: Record<string, string> = {
  'refund-delay': 'Within 14 days.',
  'opening-hours': 'At 10.',
  'office-cat': 'I do not know.',
}

// Each case gets a fresh agent: `agent.run(...)` is the stream of events runGoldenSet reads.
const runCase = (testCase: Question) =>
  defineAgent({
    name: 'help-desk',
    model: fakeModel([
      [
        { type: 'text-delta', delta: replies[testCase.id] ?? '' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 30, outputTokens: 6 },
        },
      ],
    ]),
    budget: { maxSteps: 2 },
    clock: fixedClock(0),
    ids: sequentialIds(testCase.id),
  }).run(testCase.question)

// Exact match against the expected answer; a case without an expectation is not scored.
const exactAnswer = defineScorer<Question>({
  name: 'exactAnswer',
  score: ({ case: testCase, result }) =>
    testCase.expected?.output === undefined
      ? { notScored: 'no expected answer' }
      : { score: result.output === testCase.expected.output ? 1 : 0 },
})

// A scorer that reads the events of the run: did the agent answer in a single step?
const oneStep = defineScorer({
  name: 'oneStep',
  score: ({ events }) => ({
    score: events.filter((event) => event.type === 'step.started').length === 1 ? 1 : 0,
  }),
})

describe('run a golden set and read its report', () => {
  it('given three cases, two of them with an expected answer, when runGoldenSet runs them through the agent, then the report gives each scorer its mean over scored cases only, counts the not-scored case apart and keeps one row per case in case order', async () => {
    const set: GoldenSet<Question> = { cases, run: runCase, scorers: [exactAnswer, oneStep] }

    const report = await runGoldenSet(set)

    expectTypeOf(report).toEqualTypeOf<GoldenSetReport>()
    expect(report.cases).toBe(3)
    // exactAnswer: (1 + 0) / 2 scored cases; office-cat is not scored, never counted as 0.
    expect(report.scorers).toEqual<Record<string, ScorerSummary>>({
      exactAnswer: { mean: 0.5, scored: 2, notScored: 1 },
      oneStep: { mean: 1, scored: 3, notScored: 0 },
    })
    expect(report.results).toEqual<CaseScores[]>([
      { caseId: 'refund-delay', scores: { exactAnswer: { score: 1 }, oneStep: { score: 1 } } },
      { caseId: 'opening-hours', scores: { exactAnswer: { score: 0 }, oneStep: { score: 1 } } },
      {
        caseId: 'office-cat',
        scores: { exactAnswer: { notScored: 'no expected answer' }, oneStep: { score: 1 } },
      },
    ])
    // The report is plain JSON: store it as a build artefact and compare it between versions.
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)
  })

  it('given recorded events instead of a live agent, when runGoldenSet scores them, then each scorer receives the case, every event and the RunResult folded from them', async () => {
    const seen: unknown[] = []
    const report = await runGoldenSet({
      cases: [{ id: 'q1' }],
      // Any iterable of events works: an array read back from a log, or a generator.
      run: function* () {
        yield { type: 'run.started', runId: 'run-1', agent: 'help-desk' }
        yield { type: 'run.finished', stopReason: 'end', output: 'Recorded answer.' }
      },
      scorers: [
        defineScorer({
          name: 'recorded',
          score: (input) => {
            seen.push({
              case: input.case,
              types: input.events.map((event) => event.type),
              output: input.result.output,
            })
            return { score: 1 }
          },
        }),
      ],
    })

    expect(seen).toEqual([
      { case: { id: 'q1' }, types: ['run.started', 'run.finished'], output: 'Recorded answer.' },
    ])
    expect(report.scorers.recorded).toEqual({ mean: 1, scored: 1, notScored: 0 })
  })

  it('given a scorer that never scores and an empty golden set, when runGoldenSet runs them, then the mean is null rather than 0', async () => {
    const neverScored = defineScorer({
      name: 'judge',
      score: () => ({ notScored: 'no judge model' }),
    })

    const unscored = await runGoldenSet({ cases, run: runCase, scorers: [neverScored] })
    const empty = await runGoldenSet({ cases: [], run: runCase, scorers: [neverScored] })

    expect(unscored.scorers.judge).toEqual({ mean: null, scored: 0, notScored: 3 })
    expect(empty).toEqual({
      cases: 0,
      scorers: { judge: { mean: null, scored: 0, notScored: 0 } },
      results: [],
    })
  })

  it('given an asynchronous run function, when runGoldenSet runs three cases, then each case finishes before the next one starts, so a shared store or a rate-limited model sees one run at a time', async () => {
    const log: string[] = []
    await runGoldenSet({
      cases,
      run: async function* (testCase) {
        log.push(`start ${testCase.id}`)
        // Stands in for a model call or a store read that takes time.
        await new Promise((resolve) => setTimeout(resolve, 1))
        yield* runCase(testCase)
        log.push(`end ${testCase.id}`)
      },
      scorers: [oneStep],
    })

    expect(log).toEqual([
      'start refund-delay',
      'end refund-delay',
      'start opening-hours',
      'end opening-hours',
      'start office-cat',
      'end office-cat',
    ])
  })

  it('given two cases with the same id, or two scorers with the same name, when runGoldenSet starts, then it rejects with LugosConfigError before running any case', async () => {
    let runs = 0
    const counted = (testCase: Question) => {
      runs += 1
      return runCase(testCase)
    }
    const repeatedCase = { ...cases[0], id: 'refund-delay', question: 'Again?' }

    await expect(
      runGoldenSet({ cases: [...cases, repeatedCase], run: counted, scorers: [exactAnswer] }),
    ).rejects.toThrow(LugosConfigError)
    await expect(
      runGoldenSet({ cases, run: counted, scorers: [exactAnswer, exactAnswer] }),
    ).rejects.toThrow('scorer exactAnswer appears twice')
    expect(runs).toBe(0)
  })
})
