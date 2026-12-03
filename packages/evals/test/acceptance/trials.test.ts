// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Trials, concurrency, errors and summaries of runGoldenSet (ADR 0014, sections 7 and 10):
// FR-EVL13 to FR-EVL15 and FR-EVL23. The statistics are checked against the reference values of
// ADR 0014, section 7, written here as constants and never computed by the code under test.
import { type AgentEvent, defineAgent, LugosConfigError } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterAll, describe, expect, it } from 'vitest'
import {
  checkThresholds,
  defineScorer,
  defineSummaryScorer,
  type EvalCase,
  formatReport,
  runGoldenSet,
  type ScoreResult,
  type Scorer,
} from '../../src/index.ts'

const network = denyNetwork()
afterAll(() => network.restore())

// Reference values of ADR 0014, section 7.
const PASS_AT_2_N5_C2 = 0.7
const PASS_HAT_2_N5_C2 = 0.1
const WILSON_8_OF_10 = [0.4902, 0.9433] as const
const VARIANCE_1011 = { mean: 0.75, variance: 0.25 } as const
const SE_OF_1_05_0 = { mean: 0.5, standardError: 0.288675 } as const

/** A recorded run whose output names its case and trial, so a scorer can look its score up. */
function* recorded(testCase: EvalCase, trial = 0): Iterable<AgentEvent> {
  yield { type: 'run.started', runId: `${testCase.id}-${trial}`, agent: 'a' }
  yield { type: 'run.finished', stopReason: 'end', output: `${testCase.id}:${trial}` }
}

/** A scorer reading each trial's score from a table; `null` means not scored. */
function tableScorer(table: Record<string, readonly (number | null)[]>): Scorer {
  return defineScorer({
    name: 'quality',
    score: ({ result }) => {
      const [id = '', trial = '0'] = String(result.output).split(':')
      const value = table[id]?.[Number(trial)]
      return value === null || value === undefined
        ? { notScored: `no score for ${id}` }
        : { score: value }
    },
  })
}

const casesOf = (...ids: string[]): EvalCase[] => ids.map((id) => ({ id }))

describe('FR-EVL13', () => {
  it('FR-EVL13: given runGoldenSet with trials 5, when it runs, then each case runs 5 times and the per-case and suite statistics equal the reference values; trials 1 passed explicitly gives a Wilson interval, more trials none, and no option no suite', async () => {
    const runs: string[] = []
    const counted = (testCase: EvalCase, trial?: number) => {
      runs.push(`${testCase.id}:${trial}`)
      return recorded(testCase, trial)
    }
    const passAt = await runGoldenSet({
      cases: casesOf('a'),
      run: counted,
      scorers: [tableScorer({ a: [1, 1, 0, 0, 0] })],
      trials: 5,
    })
    expect(runs).toEqual(['a:0', 'a:1', 'a:2', 'a:3', 'a:4'])
    const suiteA = passAt.suite?.quality
    expect(suiteA?.passAtK[1]).toBeCloseTo(PASS_AT_2_N5_C2, 12)
    expect(suiteA?.passHatK[1]).toBeCloseTo(PASS_HAT_2_N5_C2, 12)
    expect(suiteA?.passAtK).toHaveLength(5)
    expect(suiteA).not.toHaveProperty('wilson')
    expect(passAt.results[0]?.trials).toHaveLength(5)

    const perCase = await runGoldenSet({
      cases: casesOf('b', 'c'),
      run: recorded,
      scorers: [tableScorer({ b: [1, 0, 1, 1, null], c: [null, null, null, null, null] })],
      trials: 5,
    })
    const [b, c] = perCase.results
    expect(b?.stats?.quality).toEqual({ n: 4, passes: 3, flaky: true, ...VARIANCE_1011 })
    expect(b?.scores.quality).toEqual({ score: VARIANCE_1011.mean })
    expect(c?.stats?.quality).toEqual({ n: 0, passes: 0, mean: null, variance: null, flaky: false })
    // A case whose trials are all not scored keeps its last trial's result.
    expect(c?.scores.quality).toEqual({ notScored: 'no score for c' })
    // pass@5 needs a case with 5 scored trials: b has 4 and c none.
    expect(perCase.suite?.quality?.passAtK[4]).toBeNull()

    const suite = await runGoldenSet({
      cases: casesOf('x', 'y', 'z'),
      run: recorded,
      scorers: [tableScorer({ x: [1, 1], y: [1, 0], z: [0, 0] })],
      trials: 2,
    })
    expect(suite.suite?.quality?.mean).toBeCloseTo(SE_OF_1_05_0.mean, 12)
    expect(suite.suite?.quality?.standardError).toBeCloseTo(SE_OF_1_05_0.standardError, 6)

    const ten = casesOf(...Array.from({ length: 10 }, (_, index) => `q${index}`))
    const wilson = await runGoldenSet({
      cases: ten,
      run: recorded,
      scorers: [
        tableScorer(Object.fromEntries(ten.map(({ id }, index) => [id, [index < 8 ? 1 : 0]]))),
      ],
      trials: 1,
    })
    const [low, high] = wilson.suite?.quality?.wilson ?? []
    expect(low).toBeCloseTo(WILSON_8_OF_10[0], 4)
    expect(high).toBeCloseTo(WILSON_8_OF_10[1], 4)

    const plain = await runGoldenSet({ cases: ten, run: recorded, scorers: [tableScorer({})] })
    expect(plain).not.toHaveProperty('suite')
    expect(plain.results[0]).toStrictEqual({
      caseId: 'q0',
      scores: { quality: { notScored: 'no score for q0' } },
    })
  })
})

/** Waits `ticks` turns of the microtask queue, so runs can finish in any chosen order. */
async function after(ticks: number): Promise<void> {
  for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve()
}

describe('FR-EVL14', () => {
  it('FR-EVL14: given the same golden set with concurrency 4 and 16, runs finishing in reverse order and an id source per case, with runIds, when it runs, then the reports are deep-equal to concurrency 1 and at most concurrency runs or scorings are in flight', async () => {
    const cases = casesOf(...Array.from({ length: 10 }, (_, index) => `case-${index}`))
    let inFlight = 0
    let most = 0
    async function* slowAgent(testCase: EvalCase): AsyncIterable<AgentEvent> {
      inFlight += 1
      most = Math.max(most, inFlight)
      const agent = defineAgent({
        name: 'help-desk',
        model: fakeModel([
          [
            { type: 'text-delta', delta: `answer to ${testCase.id}` },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        budget: { maxSteps: 1 },
        clock: fixedClock(0),
        ids: sequentialIds(testCase.id),
      })
      // The first case waits longest, so the runs finish in reverse order.
      await after(200 - 20 * Number(testCase.id.slice(5)))
      yield* agent.run(testCase.id)
    }
    const settled = defineScorer({
      name: 'settled',
      score: async ({ result }) => {
        await after(3)
        inFlight -= 1
        return { score: String(result.output).endsWith('0') ? 1 : 0.5 }
      },
    })
    const reportAt = async (concurrency: number) => {
      most = 0
      const report = await runGoldenSet({
        cases,
        run: slowAgent,
        scorers: [settled],
        concurrency,
        runIds: true,
      })
      return { report, most }
    }

    const one = await reportAt(1)
    const four = await reportAt(4)
    const sixteen = await reportAt(16)

    expect(one.report.results[0]?.runId).toBe('case-01')
    expect(four.report).toStrictEqual(one.report)
    expect(sixteen.report).toStrictEqual(one.report)
    expect([one.most, four.most, sixteen.most]).toEqual([1, 4, 10])
  })
})

describe('FR-EVL15', () => {
  it('FR-EVL15: given a raw scorer that throws an Error, then a LugosConfigError, then a run whose iterable throws, when runGoldenSet runs, then the first case is not scored with scorer_failed and the others are scored, and the other two reject after the in-flight runs settle', async () => {
    const cases = casesOf('a', 'b', 'c')
    const failing = (error: Error): Scorer => ({
      name: 'fragile',
      score: (input) => {
        if (input.case.id === 'a') throw error
        return Promise.resolve({ score: 1 })
      },
    })

    const report = await runGoldenSet({
      cases,
      run: recorded,
      scorers: [failing(new Error('boom'))],
    })
    expect(report.results.map((result) => result.scores.fragile)).toEqual<ScoreResult[]>([
      { notScored: 'boom', code: 'scorer_failed' },
      { score: 1 },
      { score: 1 },
    ])

    const log: string[] = []
    async function* logged(testCase: EvalCase): AsyncIterable<AgentEvent> {
      await after(testCase.id === 'a' ? 0 : 50)
      yield* recorded(testCase)
      log.push(`end ${testCase.id}`)
    }
    const configError = runGoldenSet({
      cases,
      run: logged,
      scorers: [failing(new LugosConfigError('bad scorer'))],
      concurrency: 3,
    }).catch((error: unknown) => {
      log.push('rejected')
      throw error
    })
    await expect(configError).rejects.toThrow(LugosConfigError)
    expect(log).toEqual(['end a', 'end b', 'end c', 'rejected'])

    log.length = 0
    async function* breaking(testCase: EvalCase): AsyncIterable<AgentEvent> {
      if (testCase.id === 'a') throw new Error('stream lost')
      yield* logged(testCase)
    }
    const broken = runGoldenSet({
      cases,
      run: breaking,
      scorers: [failing(new Error('x'))],
      concurrency: 3,
    }).catch((error: unknown) => {
      log.push('rejected')
      throw error
    })
    await expect(broken).rejects.toThrow('stream lost')
    expect(log).toEqual(['end b', 'end c', 'rejected'])
  })
})

describe('FR-EVL23', () => {
  it('FR-EVL23: given a summary scorer, then one named like a scorer, when runGoldenSet, formatReport and checkThresholds run, then its value is in report.summaries, the Markdown and the threshold check, and a shared name throws LugosConfigError when the run starts', async () => {
    const accuracy = defineSummaryScorer({
      name: 'accuracy',
      score: (runs) => ({
        score:
          runs.filter(
            (run) =>
              run.scores.quality && 'score' in run.scores.quality && run.scores.quality.score === 1,
          ).length / runs.length,
      }),
    })
    const set = {
      cases: casesOf('a', 'b', 'c'),
      run: recorded,
      scorers: [tableScorer({ a: [1], b: [1], c: [0] })],
    }

    const report = await runGoldenSet({ ...set, summaryScorers: [accuracy] })

    expect(report.summaries).toEqual({ accuracy: { score: 2 / 3 } })
    expect(formatReport(report)).toContain(
      '## Summaries\n\n| Summary | Score |\n| --- | ---: |\n| accuracy | 0.667 |\n',
    )
    expect(checkThresholds(report, { accuracy: 0.9 })).toEqual([
      { scorer: 'accuracy', minimum: 0.9, mean: 2 / 3, passed: false },
    ])
    let runs = 0
    const named = defineSummaryScorer({ name: 'quality', score: () => ({ score: 1 }) })
    await expect(
      runGoldenSet({
        ...set,
        run: (testCase) => {
          runs += 1
          return recorded(testCase)
        },
        summaryScorers: [named],
      }),
    ).rejects.toThrow(LugosConfigError)
    expect(runs).toBe(0)
  })
})
