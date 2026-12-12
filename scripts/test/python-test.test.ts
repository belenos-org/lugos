// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The coverage thresholds of py-test (ADR 0018, section 8; NFR-LANG4): at least 90 % of lines and
// 85 % of branches for each Python package the reference covers, read from coverage.py's JSON.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentWave3, presentWave4, presentWave5 } from '../lib/parity.ts'
import {
  coverageTotals,
  coverageViolations,
  PY_COVERAGE_THRESHOLDS,
  PY_COVERED,
} from '../lib/python-test.ts'

const report = (lines: [number, number], branches: [number, number]) => ({
  meta: { version: '7.18.0', branch_coverage: true },
  files: {},
  totals: {
    covered_lines: lines[0],
    num_statements: lines[1],
    covered_branches: branches[0],
    num_branches: branches[1],
    percent_covered: 0,
  },
})

describe('py-test coverage', () => {
  it('covers the packages the reference covers that Python implements, at the reference thresholds', () => {
    // With each wave-3 package whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    const wave3 = presentWave3(join(import.meta.dirname, '..', '..'), 'python')
    // With each wave-4 package whose directory exists (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved").
    const wave4 = presentWave4(join(import.meta.dirname, '..', '..'))
    expect(PY_COVERED).toEqual([
      ...['core', 'tools', 'hitl', 'rag', 'evals', 'otel'],
      ...wave3,
      ...wave4,
      // With each wave-5 package whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
      ...presentWave5(join(import.meta.dirname, '..', '..'), 'python'),
    ])
    expect(PY_COVERAGE_THRESHOLDS).toEqual({ lines: 90, branches: 85 })
  })

  it('reads line and branch percentages from the totals, a package without branches at 100 %', () => {
    expect(coverageTotals(report([9, 10], [17, 20]))).toEqual({ lines: 90, branches: 85 })
    expect(coverageTotals(report([3, 3], [0, 0]))).toEqual({ lines: 100, branches: 100 })
    expect(coverageTotals({ totals: { covered_lines: 'x' } })).toBeNull()
    expect(coverageTotals('not a report')).toBeNull()
  })

  it('passes at the thresholds and fails below either, naming the package', () => {
    expect(coverageViolations('core', { lines: 90, branches: 85 })).toEqual([])
    expect(coverageViolations('core', { lines: 89.9, branches: 84 })).toEqual([
      'python/core: line coverage 89.9 % is below 90 %',
      'python/core: branch coverage 84 % is below 85 %',
    ])
    expect(coverageViolations('tools', null)).toEqual([
      'python/tools: no coverage report: the package has no tests, or they did not run',
    ])
  })
})
