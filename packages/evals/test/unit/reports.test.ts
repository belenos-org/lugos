// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkThresholds, formatReport, type GoldenSetReport, readCases } from '../../src/index.ts'

const report: GoldenSetReport = {
  cases: 1,
  scorers: { 'a|b': { mean: null, scored: 0, notScored: 1 } },
  results: [{ caseId: 'q|1\nsecond line', scores: {} }],
}

describe('readCases', () => {
  it('reads CRLF line ends, whitespace-only lines and extra fields', () => {
    expect(readCases('{"id":"q1","tags":["x"]}\r\n   \r\n{"id":"q2"}')).toEqual([
      { id: 'q1', tags: ['x'] },
      { id: 'q2' },
    ])
    expect(readCases('')).toEqual([])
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
  it('escapes table cells, folds line breaks and shows a scorer with no scored case', () => {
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
        '',
        '## Cases',
        '',
        '| Case | a\\|b |',
        '| --- | ---: |',
        '| q\\|1 second line | not scored |',
        '',
      ].join('\n'),
    )
  })
})

describe('checkThresholds', () => {
  it('rejects an inherited property name and checks no threshold as none', () => {
    expect(() => checkThresholds(report, { toString: 0.5 })).toThrow(
      'threshold for unknown scorer toString',
    )
    expect(checkThresholds(report, {})).toEqual([])
  })
})
