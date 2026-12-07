// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL0 (ADR 0014, section 2): with no new option, the report, its Markdown and the threshold
// check are exactly 0.9.0's. The literals below were captured from 0.9.0 before M11 began, and
// `toStrictEqual` also refuses any new key, even one holding `undefined`. The recorded
// `examples/golden-live/report.json` is the second guard of this criterion.
import type { AgentEvent } from '@lugos/core'
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterAll, describe, expect, it } from 'vitest'
import {
  abstainedCorrectly,
  checkThresholds,
  defineScorer,
  type EvalCase,
  formatReport,
  runGoldenSet,
  schemaValid,
} from '../../src/index.ts'

const network = denyNetwork()
afterAll(() => network.restore())

const cases: readonly EvalCase[] = [
  { id: 'answered', shouldAbstain: false },
  { id: 'abstained', shouldAbstain: true },
  { id: 'unlabelled' },
]

function* recorded(testCase: EvalCase): Iterable<AgentEvent> {
  yield { type: 'run.started', runId: `run-${testCase.id}`, agent: 'help-desk' }
  yield { type: 'step.started', step: 1 }
  yield { type: 'tool.call', call: { callId: 'c1', name: 'search', input: '{"q":"refunds"}' } }
  const output = testCase.id === 'abstained' ? '' : 'Within 14 days.'
  yield { type: 'run.finished', stopReason: 'end', output }
}

const anyString = {
  '~standard': {
    validate: (value: unknown) =>
      typeof value === 'string' && value !== '' ? {} : { issues: ['empty'] },
  },
}

const scorers = [
  abstainedCorrectly({ abstained: ({ result }) => result.output === '' }),
  schemaValid(anyString),
  defineScorer({
    name: 'judge',
    score: ({ case: testCase }) =>
      testCase.id === 'answered' ? { score: 0.5 } : { notScored: 'no judge model' },
  }),
]

describe('FR-EVL0', () => {
  it('FR-EVL0: given existing golden sets with no new option, when runGoldenSet, formatReport and checkThresholds run, then the output is deep-equal to 0.9.0 and carries no new key', async () => {
    const report = await runGoldenSet({ cases, run: recorded, scorers })

    expect(report).toStrictEqual({
      cases: 3,
      scorers: {
        abstainedCorrectly: { mean: 1, scored: 2, notScored: 1 },
        schemaValid: { mean: 2 / 3, scored: 3, notScored: 0 },
        judge: { mean: 0.5, scored: 1, notScored: 2 },
      },
      results: [
        {
          caseId: 'answered',
          scores: {
            abstainedCorrectly: { score: 1 },
            schemaValid: { score: 1 },
            judge: { score: 0.5 },
          },
        },
        {
          caseId: 'abstained',
          scores: {
            abstainedCorrectly: { score: 1 },
            schemaValid: { score: 0 },
            judge: { notScored: 'no judge model' },
          },
        },
        {
          caseId: 'unlabelled',
          scores: {
            abstainedCorrectly: { notScored: 'case unlabelled has no shouldAbstain label' },
            schemaValid: { score: 1 },
            judge: { notScored: 'no judge model' },
          },
        },
      ],
    })
    expect(formatReport(report)).toBe(MARKDOWN_090)
    expect(checkThresholds(report, { judge: 0.6, schemaValid: 0.5 })).toStrictEqual([
      { scorer: 'judge', minimum: 0.6, mean: 0.5, passed: false },
      { scorer: 'schemaValid', minimum: 0.5, mean: 2 / 3, passed: true },
    ])
  })
})

const MARKDOWN_090 = [
  '# Golden-set report',
  '',
  'Cases: 3',
  '',
  '## Scorers',
  '',
  '| Scorer | Mean | Scored | Not scored |',
  '| --- | ---: | ---: | ---: |',
  '| abstainedCorrectly | 1.000 | 2 | 1 |',
  '| judge | 0.500 | 1 | 2 |',
  '| schemaValid | 0.667 | 3 | 0 |',
  '',
  '## Cases',
  '',
  '| Case | abstainedCorrectly | judge | schemaValid |',
  '| --- | ---: | ---: | ---: |',
  '| answered | 1.000 | 0.500 | 1.000 |',
  '| abstained | 1.000 | not scored | 0.000 |',
  '| unlabelled | not scored | not scored | 1.000 |',
  '',
].join('\n')
