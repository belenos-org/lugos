// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runs a golden set and reports its scores (ADR 0004, section 5; ADR 0014, section 7). Runs are
// written by index, so the report is the same for every `concurrency`; with no new option it is
// exactly the 0.9.0 report.
import type { AgentEvent } from '@lugos/core'
import { LugosConfigError, resultFromEvents } from '@lugos/core'
import {
  buildReport,
  type CaseScores,
  checkUnique,
  type GoldenSetReport,
  type SuiteStats,
  type TrialStats,
} from '../domain/report.ts'
import {
  checkName,
  checkScore,
  type EvalCase,
  type ScoreResult,
  type ScorerInput,
} from '../domain/score.ts'
import { suiteStats, trialStats } from '../domain/stats.ts'
import type { Scorer } from './scorers.ts'

/**
 * A golden set: its cases, how to run one (for example `agent.run(...)`), its scorers and summary
 * scorers. `trials` (default 1) runs each case that many times, `passAt` (default 1) is the score
 * a trial passes at, `concurrency` (default 1) bounds the runs and scorings in flight, and
 * `runIds` copies each run's id into the report.
 */
export type GoldenSet<Case extends EvalCase> = {
  readonly cases: readonly Case[]
  readonly run: (testCase: Case, trial: number) => AsyncIterable<AgentEvent> | Iterable<AgentEvent>
  readonly scorers: readonly Scorer<Case>[]
  readonly summaryScorers?: readonly SummaryScorer<Case>[]
  readonly trials?: number
  readonly passAt?: number
  readonly concurrency?: number
  readonly runIds?: boolean
}

/** What a summary scorer receives for each run: the scorer input and the run's scores. */
export type SummaryInput<Case extends EvalCase = EvalCase> = ScorerInput<Case> & {
  readonly scores: { readonly [scorer: string]: ScoreResult }
}

/** A named scorer over every run of the golden set, in case then trial order. */
export type SummaryScorer<Case extends EvalCase = EvalCase> = {
  readonly name: string
  readonly score: (runs: readonly SummaryInput<Case>[]) => Promise<ScoreResult>
}

/** Defines a summary scorer; a score outside [0, 1] rejects with `LugosConfigError`. */
export function defineSummaryScorer<Case extends EvalCase = EvalCase>(definition: {
  readonly name: string
  readonly score: (runs: readonly SummaryInput<Case>[]) => ScoreResult | Promise<ScoreResult>
}): SummaryScorer<Case> {
  const name = checkName(definition.name)
  return { name, score: async (runs) => checkScore(name, await definition.score(runs)) }
}

type Scores = { readonly [scorer: string]: ScoreResult }

/** Runs `work` on indices 0 … count − 1, at most `width` at once; the first failure rejects once
 * the work in flight has settled, and no new work starts after it. */
async function pool(count: number, width: number, work: (index: number) => Promise<void>) {
  let next = 0
  let failure: { readonly error: unknown } | undefined
  const worker = async () => {
    while (failure === undefined && next < count) {
      const index = next
      next += 1
      try {
        await work(index)
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, count) }, worker))
  if (failure !== undefined) throw failure.error
}

/** A scorer that throws an `Error` gives `scorer_failed`; a `LugosConfigError` still rejects. */
async function scoreSafely<Input>(
  scorer: { readonly score: (input: Input) => Promise<ScoreResult> },
  input: Input,
): Promise<ScoreResult> {
  try {
    return await scorer.score(input)
  } catch (error) {
    if (error instanceof LugosConfigError || !(error instanceof Error)) throw error
    return { notScored: error.message, code: 'scorer_failed' }
  }
}

function checkCount(what: string, value: number, minimum: number): number {
  if (!Number.isInteger(value) || value < minimum) {
    throw new LugosConfigError(`${what} must be an integer of at least ${minimum}, not ${value}`)
  }
  return value
}

const NO_TRIAL: ScoreResult = { notScored: 'no trial', code: 'not_applicable' }

const scoreOf = (result: ScoreResult | undefined) =>
  result !== undefined && 'score' in result ? [result.score] : []

/**
 * Runs each case `trials` times, collects its events, folds its `RunResult` from them, and scores
 * it with every scorer, at most `concurrency` runs or scorings at once. Repeated case ids or
 * scorer names, and invalid options, throw `LugosConfigError` before any run.
 */
export async function runGoldenSet<Case extends EvalCase>(
  set: GoldenSet<Case>,
): Promise<GoldenSetReport> {
  const names = set.scorers.map((scorer) => scorer.name)
  const summaries = set.summaryScorers ?? []
  checkUnique('scorer', [...names, ...summaries.map((summary) => summary.name)])
  checkUnique(
    'case',
    set.cases.map((testCase) => testCase.id),
  )
  const trials = checkCount('trials', set.trials ?? 1, 1)
  const width = checkCount('concurrency', set.concurrency ?? 1, 1)
  const passAt = set.passAt ?? 1
  if (!(passAt >= 0 && passAt <= 1))
    throw new LugosConfigError(`passAt ${passAt} is outside [0, 1]`)

  const runs: (SummaryInput<Case> & { readonly runId?: string })[] = []
  await pool(set.cases.length * trials, width, async (index) => {
    const testCase = set.cases[Math.floor(index / trials)]
    if (testCase === undefined) return
    const events: AgentEvent[] = []
    for await (const event of set.run(testCase, index % trials)) events.push(event)
    const input = { case: testCase, events, result: resultFromEvents(events) }
    const scores: [string, ScoreResult][] = []
    for (const scorer of set.scorers) scores.push([scorer.name, await scoreSafely(scorer, input)])
    const started = events.find((event) => event.type === 'run.started')
    const runId = set.runIds && started?.type === 'run.started' ? started.runId : undefined
    runs[index] = { ...input, scores: Object.fromEntries(scores), ...(runId && { runId }) }
  })

  const suite = new Map<string, TrialStats[]>(names.map((name) => [name, []]))
  const results = set.cases.map((testCase, caseIndex): CaseScores => {
    const own = runs.slice(caseIndex * trials, (caseIndex + 1) * trials)
    const scores: Record<string, ScoreResult> = {}
    const stats: Record<string, TrialStats> = {}
    for (const name of names) {
      const each = trialStats(
        own.flatMap(({ scores }) => scoreOf(scores[name])),
        passAt,
      )
      stats[name] = each
      suite.get(name)?.push(each)
      // The case mean, or when no trial was scored the last trial's result.
      scores[name] =
        each.mean === null ? (own.at(-1)?.scores[name] ?? NO_TRIAL) : { score: each.mean }
    }
    const [first] = own
    if (trials === 1 && first !== undefined) {
      return {
        caseId: testCase.id,
        ...(first.runId && { runId: first.runId }),
        scores: first.scores,
      }
    }
    const trialScores = own.map(({ runId, scores }) => ({ ...(runId && { runId }), scores }))
    return { caseId: testCase.id, scores, trials: trialScores, stats }
  })

  const report = buildReport(names, results)
  const summarized: [string, ScoreResult][] = []
  for (const summary of summaries) summarized.push([summary.name, await scoreSafely(summary, runs)])
  const withSuite = set.trials !== undefined || set.passAt !== undefined
  return {
    ...report,
    ...(set.summaryScorers !== undefined && { summaries: Object.fromEntries(summarized) }),
    ...(withSuite && {
      suite: Object.fromEntries(
        names.map((name): [string, SuiteStats] => [
          name,
          suiteStats(suite.get(name) ?? [], trials),
        ]),
      ),
    }),
  }
}
