// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check which tools an agent calls, and with which arguments, against what a case expects.
import type { AgentEvent, JsonValue } from '@lugos/core'
import {
  type ArgsMode,
  type ArgsRule,
  type EvalCase,
  type NotScoredCode,
  runGoldenSet,
  type TrajectoryEntry,
  type TrajectoryOptions,
  type TrajectoryOrder,
  trajectoryMatch,
} from '@lugos/evals'
import { describe, expect, it } from 'vitest'

// Recorded runs: the tool calls each case made, as the model sent them (JSON text).
const runs: Record<string, readonly { readonly name: string; readonly input: string }[]> = {
  'book-trip': [
    { name: 'weather', input: '{"city":"Lyon"}' },
    { name: 'search_flights', input: '{"to":"LYS","date":"2026-12-24","seat":"aisle"}' },
  ],
  'no-tools': [],
}

function* recorded(testCase: EvalCase): Iterable<AgentEvent> {
  yield { type: 'run.started', runId: `run-${testCase.id}`, agent: 'travel' }
  for (const [index, call] of (runs[testCase.id] ?? []).entries()) {
    yield { type: 'tool.call', call: { callId: `c${index}`, ...call } }
  }
  yield { type: 'run.finished', stopReason: 'end', output: 'Booked.' }
}

// What the case expects: the flight search must happen, with the right destination and date;
// other arguments and other tools do not matter.
const flight: TrajectoryEntry = { name: 'search_flights', input: { to: 'LYS', date: '2026-12-24' } }
const cases: readonly EvalCase[] = [
  { id: 'book-trip', expected: { trajectory: [flight] } },
  { id: 'no-tools' },
]

describe('score the tool calls of a run', () => {
  it('given a run with an extra tool call and extra arguments, when trajectoryMatch scores it with includes and partial arguments, then it scores 1, and a case without an expected trajectory is not scored', async () => {
    const order: TrajectoryOrder = 'includes'
    const args: ArgsMode = 'partial'
    const options: TrajectoryOptions = { order, args }

    const report = await runGoldenSet({ cases, run: recorded, scorers: [trajectoryMatch(options)] })

    expect(report.results[0]?.scores.trajectoryMatch).toEqual({ score: 1 })
    const notApplicable: NotScoredCode = 'not_applicable'
    expect(report.results[1]?.scores.trajectoryMatch).toEqual({
      notScored: 'case no-tools has no expected trajectory',
      code: notApplicable,
    })
    // Not scored is never 0: the mean is over scored cases only.
    expect(report.scorers.trajectoryMatch).toEqual({ mean: 1, scored: 1, notScored: 1 })
  })

  it('given a date the model may write in another format, when a tool override compares it with a function, then that rule wins over the global argument mode', async () => {
    const sameDay: ArgsRule = (actual: JsonValue, expected: JsonValue) =>
      JSON.stringify(actual).includes('2026-12-24') && JSON.stringify(expected).includes('LYS')
    const strict = trajectoryMatch({ order: 'includes', args: 'exact' })
    const lenient = trajectoryMatch({
      order: 'includes',
      args: 'exact',
      tools: { search_flights: sameDay },
    })

    const report = await runGoldenSet({
      cases: cases.slice(0, 1),
      run: recorded,
      scorers: [strict, { ...lenient, name: 'trajectoryMatchLenient' }],
    })

    expect(report.results[0]?.scores).toEqual({
      trajectoryMatch: { score: 0 },
      trajectoryMatchLenient: { score: 1 },
    })
  })
})
