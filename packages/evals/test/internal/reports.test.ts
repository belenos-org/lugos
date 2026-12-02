// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal tests. They exist for the coverage thresholds of vitest.config.ts (90 % of lines and
// 85 % of branches of packages/evals/src on Node), which only count code loaded from src/: the
// usage tests load the built entry point and count for nothing there. They keep the coverage of
// the suite before M10 (100 % of lines, 98 % of branches). The documentation is in ../usage/.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkThresholds, formatReport, type GoldenSetReport, readCases } from '../../src/index.ts'

const report: GoldenSetReport = {
  cases: 1,
  scorers: {
    b: { mean: 0.5, scored: 1, notScored: 0 },
    'a|b': { mean: null, scored: 0, notScored: 1 },
  },
  results: [{ caseId: 'q|1\nsecond line', scores: { b: { score: 0.5 } } }],
}

describe('readCases', () => {
  it('reads CRLF line ends, whitespace-only lines and extra fields', () => {
    expect(
      readCases('{"id":"q1","tags":["x"],"shouldAbstain":true}\r\n   \r\n{"id":"q2"}'),
    ).toEqual([{ id: 'q1', tags: ['x'], shouldAbstain: true }, { id: 'q2' }])
  })

  it('names the line of a null, a missing id, a non-boolean shouldAbstain and a repeated id', () => {
    expect(() => readCases('null')).toThrow('line 1: not a JSON object')
    expect(() => readCases('\n{"question":"one"}')).toThrow('line 2: no string id')
    expect(() => readCases('{"id":"q1","shouldAbstain":"yes"}')).toThrow(
      'line 1: shouldAbstain is not a boolean',
    )
    expect(() => readCases('{"id":"q1"}\n{"id":"q1"}')).toThrow('line 2: id q1 already on line 1')
    expect(() => readCases('{')).toThrow(LugosConfigError)
  })
})

describe('formatReport', () => {
  it('sorts scorers, escapes table cells, folds line breaks and shows a scorer with no scored case', () => {
    expect(formatReport(report)).toBe(
      [
        '# Golden-set report',
        '',
        'Cases: 1',
        '',
        '## Scorers',
        '',
        '| Scorer | Mean | Scored | Not scored |',
        '| --- | ---: | ---: | ---: |',
        '| a\\|b | no scored case | 0 | 1 |',
        '| b | 0.500 | 1 | 0 |',
        '',
        '## Cases',
        '',
        '| Case | a\\|b | b |',
        '| --- | ---: | ---: |',
        '| q\\|1 second line | not scored | 0.500 |',
        '',
      ].join('\n'),
    )
  })
})

describe('checkThresholds', () => {
  it('passes a mean equal to its minimum, fails a lower one and fails a scorer with no scored case', () => {
    expect(checkThresholds(report, { b: 0.5 })[0]?.passed).toBe(true)
    expect(checkThresholds(report, { b: 0.6 })[0]?.passed).toBe(false)
    expect(checkThresholds(report, { 'a|b': 0 })).toEqual([
      { scorer: 'a|b', minimum: 0, mean: null, passed: false, reason: 'no scored case' },
    ])
  })

  it('rejects an inherited property name and checks no threshold as none', () => {
    expect(() => checkThresholds(report, { toString: 0.5 })).toThrow(
      'threshold for unknown scorer toString',
    )
    expect(checkThresholds(report, {})).toEqual([])
  })
})
