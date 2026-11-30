// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  checkThresholds,
  defineScorer,
  formatReport,
  type GoldenSetReport,
  readCases,
  runGoldenSet,
  type ScoreResult,
} from '../../src/index.ts'
import { runOf } from '../support/runs.ts'

describe('JSONL datasets, Markdown reports and thresholds', () => {
  it('FR-EV1: given JSONL text with three cases, a blank line and a trailing newline; texts with a line that is not JSON, a line holding an array, a case without a string id, and a repeated id, when readCases reads each, then the first gives the three cases in file order; each other throws LugosConfigError naming the line number', () => {
    const text = [
      '{"id":"q2","question":"two","shouldAbstain":false}',
      '{"id":"q1","question":"one"}',
      '',
      '{"id":"q3","question":"three","shouldAbstain":true}',
      '',
    ].join('\n')

    expect(readCases(text)).toEqual([
      { id: 'q2', question: 'two', shouldAbstain: false },
      { id: 'q1', question: 'one' },
      { id: 'q3', question: 'three', shouldAbstain: true },
    ])

    const invalid: readonly (readonly [string, number])[] = [
      ['{"id":"q1"}\n{"id": "q2",\n', 2],
      ['{"id":"q1"}\n\n["q2"]\n', 3],
      ['{"id":"q1"}\n{"id":2,"question":"two"}\n', 2],
      ['{"id":"q1"}\n{"id":"q2"}\n\n{"id":"q1"}\n', 4],
    ]
    for (const [lines, line] of invalid) {
      expect(() => readCases(lines)).toThrow(LugosConfigError)
      expect(() => readCases(lines)).toThrow(new RegExp(`^line ${line}: `))
    }
  })

  it("FR-EV2: given a GoldenSetReport with two scorers, scored and not-scored cases, and means with long decimals; a copy whose scorer keys were inserted in the other order, when formatReport renders the report twice and the copy once, then the three outputs are byte-identical and equal the expected Markdown: scorers by name, cases in the report's order, means with three decimals, not-scored cases counted apart, no date", () => {
    const report: GoldenSetReport = {
      cases: 3,
      scorers: {
        citationsInContext: { mean: (1 / 3 + 1) / 2, scored: 2, notScored: 1 },
        abstainedCorrectly: { mean: 1 / 3, scored: 3, notScored: 0 },
      },
      results: [
        {
          caseId: 'q2',
          scores: { citationsInContext: { score: 1 / 3 }, abstainedCorrectly: { score: 1 } },
        },
        {
          caseId: 'q1',
          scores: { citationsInContext: { score: 1 }, abstainedCorrectly: { score: 0 } },
        },
        {
          caseId: 'q3',
          scores: {
            citationsInContext: { notScored: 'no citation' },
            abstainedCorrectly: { score: 0 },
          },
        },
      ],
    }
    const copy: GoldenSetReport = {
      cases: 3,
      scorers: {
        abstainedCorrectly: { mean: 1 / 3, scored: 3, notScored: 0 },
        citationsInContext: { mean: (1 / 3 + 1) / 2, scored: 2, notScored: 1 },
      },
      results: [
        {
          caseId: 'q2',
          scores: { abstainedCorrectly: { score: 1 }, citationsInContext: { score: 1 / 3 } },
        },
        {
          caseId: 'q1',
          scores: { abstainedCorrectly: { score: 0 }, citationsInContext: { score: 1 } },
        },
        {
          caseId: 'q3',
          scores: {
            abstainedCorrectly: { score: 0 },
            citationsInContext: { notScored: 'no citation' },
          },
        },
      ],
    }

    const outputs = [formatReport(report), formatReport(report), formatReport(copy)]

    expect(outputs[1]).toBe(outputs[0])
    expect(outputs[2]).toBe(outputs[0])
    expect(outputs[0]).toBe(
      [
        '# Golden-set report',
        '',
        'Cases: 3',
        '',
        '## Scorers',
        '',
        '| Scorer | Mean | Scored | Not scored |',
        '| --- | ---: | ---: | ---: |',
        '| abstainedCorrectly | 0.333 | 3 | 0 |',
        '| citationsInContext | 0.667 | 2 | 1 |',
        '',
        '## Cases',
        '',
        '| Case | abstainedCorrectly | citationsInContext |',
        '| --- | ---: | ---: |',
        '| q2 | 1.000 | 0.333 |',
        '| q1 | 0.000 | 1.000 |',
        '| q3 | 0.000 | not scored |',
        '',
      ].join('\n'),
    )
  })

  it('FR-EV3: given a report and thresholds: one met, one missed, one for a scorer whose cases are all not scored; a threshold naming an unknown scorer, when checkThresholds checks them, then the first passes; the second fails with its mean and minimum; the third fails with "no scored case"; not-scored cases never count as 0; the unknown scorer throws LugosConfigError', async () => {
    const table: { readonly [caseId: string]: { readonly [scorer: string]: ScoreResult } } = {
      q1: { relevance: { score: 1 }, faithfulness: { score: 0.5 } },
      q2: { relevance: { score: 0.5 }, faithfulness: { score: 0.5 } },
      q3: { relevance: { notScored: 'no label' }, faithfulness: { notScored: 'no label' } },
    }
    const scorer = (name: string) =>
      defineScorer({
        name,
        score: ({ case: testCase }) => table[testCase.id]?.[name] ?? { notScored: 'no judge' },
      })
    const report = await runGoldenSet({
      cases: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }],
      run: () => runOf([]).events,
      scorers: [scorer('relevance'), scorer('faithfulness'), scorer('judged')],
    })

    // relevance's mean is 0.75 over its two scored cases; counting q3 as 0 would give 0.5.
    expect(checkThresholds(report, { relevance: 0.75, faithfulness: 0.7, judged: 0.5 })).toEqual([
      { scorer: 'faithfulness', mean: 0.5, minimum: 0.7, passed: false },
      { scorer: 'judged', mean: null, minimum: 0.5, passed: false, reason: 'no scored case' },
      { scorer: 'relevance', mean: 0.75, minimum: 0.75, passed: true },
    ])
    expect(() => checkThresholds(report, { relevance: 0.5, unknown: 0.5 })).toThrow(
      LugosConfigError,
    )
    expect(() => checkThresholds(report, { relevance: 0.5, unknown: 0.5 })).toThrow(/unknown/)
  })
})
