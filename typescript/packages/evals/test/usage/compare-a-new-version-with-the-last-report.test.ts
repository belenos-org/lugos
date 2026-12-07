// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: compare the golden-set report of a new version with the last one, case by case, before
// deciding whether it is better.
import type { AgentEvent } from '@lugos/core'
import {
  type CompareOptions,
  compareReports,
  type EvalCase,
  exactMatch,
  formatComparison,
  type ReportComparison,
  runGoldenSet,
  type ScorerComparison,
  type Unpaired,
} from '@lugos/evals'
import { seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const cases: readonly EvalCase[] = ['refunds', 'hours', 'shipping', 'returns'].map((id) => ({
  id,
  expected: { output: `answer to ${id}` },
}))

// Each version's answers, as recorded runs: the new one fixes "hours" and breaks nothing.
const run = (wrong: readonly string[]) =>
  function* (testCase: EvalCase): Iterable<AgentEvent> {
    const output = wrong.includes(testCase.id) ? 'I do not know.' : `answer to ${testCase.id}`
    yield { type: 'run.started', runId: `run-${testCase.id}`, agent: 'help-desk' }
    yield { type: 'run.finished', stopReason: 'end', output }
  }

describe('compare a new version with the last report', () => {
  it('given the reports of two versions, when compareReports pairs their cases, then it gives the mean difference, the cases that improved or regressed, a sign-test p-value and, with a seeded random source, a bootstrap interval', async () => {
    const last = await runGoldenSet({
      cases,
      run: run(['hours', 'returns']),
      scorers: [exactMatch()],
    })
    const next = await runGoldenSet({ cases, run: run(['returns']), scorers: [exactMatch()] })

    // The resample count is the application's choice, like the random source.
    const options: CompareOptions = { random: () => random.next(), resamples: 1000 }
    const random = seededRandom(7)
    const comparison: ReportComparison = compareReports(last, next, options)

    const exact: ScorerComparison | undefined = comparison.scorers.exactMatch
    expect(exact).toMatchObject({
      pairs: 4,
      meanDifference: 0.25,
      improved: ['hours'],
      regressed: [],
    })
    // One discordant case is no evidence: the sign test says so.
    expect(exact?.signTestP).toBe(1)
    expect(exact?.interval?.[0]).toBeLessThanOrEqual(0.25)
    const unpaired: Unpaired = comparison.unpaired.cases
    expect(unpaired).toEqual({ base: [], candidate: [] })
    // The same report pair gives the same Markdown, ready for a pull request comment.
    expect(formatComparison(comparison)).toContain('| exactMatch | 4 | 0.250 | 1 | 0 | 1.0000 |')
  })
})
