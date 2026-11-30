// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runs a golden set case by case, in order, and reports its scores (ADR 0004, section 5).
import type { AgentEvent } from '@lugos/core'
import { resultFromEvents } from '@lugos/core'
import {
  buildReport,
  type CaseScores,
  checkUnique,
  type GoldenSetReport,
} from '../domain/report.ts'
import type { EvalCase, ScoreResult } from '../domain/score.ts'
import type { Scorer } from './scorers.ts'

/** A golden set: its cases, how to run one (for example `agent.run(...)`), and its scorers. */
export type GoldenSet<Case extends EvalCase> = {
  readonly cases: readonly Case[]
  readonly run: (testCase: Case) => AsyncIterable<AgentEvent> | Iterable<AgentEvent>
  readonly scorers: readonly Scorer<Case>[]
}

/**
 * Runs each case, collects its events, folds its `RunResult` from them, and scores it with
 * every scorer. Cases run one after another, so a deterministic run gives the same report.
 */
export async function runGoldenSet<Case extends EvalCase>(
  set: GoldenSet<Case>,
): Promise<GoldenSetReport> {
  const names = set.scorers.map((scorer) => scorer.name)
  checkUnique('scorer', names)
  checkUnique(
    'case',
    set.cases.map((testCase) => testCase.id),
  )
  const results: CaseScores[] = []
  for (const testCase of set.cases) {
    const events: AgentEvent[] = []
    for await (const event of set.run(testCase)) events.push(event)
    const input = { case: testCase, events, result: resultFromEvents(events) }
    const scores: [string, ScoreResult][] = []
    for (const scorer of set.scorers) scores.push([scorer.name, await scorer.score(input)])
    results.push({ caseId: testCase.id, scores: Object.fromEntries(scores) })
  }
  return buildReport(names, results)
}
