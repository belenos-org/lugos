// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG27, run part (ADR 0018, sections 7 and 8): `rs-test` reads each covered crate's line and
// region coverage from `llvm-cov export` and holds it to the reference's thresholds. The real
// toolchain runs in `scripts/test/rust-tools.check.ts`; these tests read a planted report.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentRustWave4, presentWave3, presentWave5 } from '../lib/parity.ts'
import {
  coverableLines,
  crateCoverage,
  RS_COVERAGE_THRESHOLDS,
  RS_COVERED,
  rustCoverageViolations,
} from '../lib/rust-test.ts'

const summary = (lines: [number, number], regions: [number, number]) => ({
  lines: { count: lines[0], covered: lines[1], percent: 0 },
  regions: { count: regions[0], covered: regions[1], notcovered: 0, percent: 0 },
  functions: { count: 1, covered: 1, percent: 100 },
})

/** An `llvm-cov export --summary-only` report, with absolute paths as the container sees them. */
const REPORT = {
  type: 'llvm.coverage.json.export',
  version: '2.0.1',
  data: [
    {
      files: [
        { filename: '/app/rust/core/src/lib.rs', summary: summary([60, 57], [40, 35]) },
        { filename: '/app/rust/core/src/domain/events.rs', summary: summary([40, 38], [20, 18]) },
        { filename: '/app/rust/core/src/domain/tests.rs', summary: summary([50, 0], [50, 0]) },
        { filename: '/app/rust/core/tests/acceptance_run.rs', summary: summary([30, 0], [9, 0]) },
        { filename: '/app/rust/tools/src/lib.rs', summary: summary([10, 8], [10, 8]) },
        { filename: '/app/rust/core-extra/src/lib.rs', summary: summary([10, 0], [10, 0]) },
      ],
      totals: summary([200, 103], [139, 61]),
    },
  ],
}

describe('crate coverage', () => {
  it('sums the files of the crate’s src/, without tests.rs, tests/ or another crate sharing its prefix', () => {
    // core: lines 95 of 100, regions 53 of 60.
    expect(crateCoverage(REPORT, '/app', 'core')).toEqual({ lines: 95, regions: 88.3 })
    expect(crateCoverage(REPORT, '/app', 'tools')).toEqual({ lines: 80, regions: 80 })
    expect(crateCoverage(REPORT, '/app', 'testing')).toBeNull()
  })

  it('refuses a report that is not an llvm-cov export', () => {
    expect(crateCoverage({ data: 'x' }, '/app', 'core')).toBeNull()
  })

  it('FR-LANG27, FR-LANG32: holds lugos-core, lugos-tools and the wave-2 crates to 90 % of lines and 85 % of regions', () => {
    expect(RS_COVERAGE_THRESHOLDS).toEqual({ lines: 90, regions: 85 })
    // With each wave-3 crate whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    const wave3 = presentWave3(join(import.meta.dirname, '..', '..'), 'rust')
    // With each Rust wave-4 crate whose directory exists (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
    const wave4 = presentRustWave4(join(import.meta.dirname, '..', '..'))
    expect(RS_COVERED).toEqual([
      ...['core', 'tools', 'hitl', 'rag', 'evals', 'otel'],
      ...wave3,
      ...wave4,
      // With each wave-5 crate whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
      ...presentWave5(join(import.meta.dirname, '..', '..'), 'rust'),
    ])
  })

  it('FR-LANG27: given a covered crate below either threshold, or with no coverage data, when rs-test checks it, then each miss fails naming the crate', () => {
    expect(rustCoverageViolations('core', { lines: 95, regions: 88.3 })).toEqual([])
    expect(rustCoverageViolations('tools', { lines: 80, regions: 80 })).toEqual([
      'rust/tools: line coverage 80 % is below 90 %',
      'rust/tools: region coverage 80 % is below 85 %',
    ])
    expect(rustCoverageViolations('core', null)).toEqual([
      'rust/core: no coverage data: the crate has no tests, or they did not run',
    ])
  })

  it('passes a covered crate whose src/ has no code line, as Python passes an empty package (maintainer, 4 Dec), and still fails one with code and no data or under a threshold', () => {
    expect(rustCoverageViolations('tools', null, 0)).toEqual([])
    expect(rustCoverageViolations('tools', null, 1)).toEqual([
      'rust/tools: no coverage data: the crate has no tests, or they did not run',
    ])
    expect(rustCoverageViolations('tools', { lines: 89.9, regions: 90 }, 0)).toEqual([
      'rust/tools: line coverage 89.9 % is below 90 %',
    ])
  })

  it('counts as coverable every code line but the crate attributes (#![…]), which llvm-cov never maps', () => {
    const skeleton = [
      '// SPDX-FileCopyrightText: x',
      '//! Ready-made tools.',
      '#![forbid(unsafe_code)]',
      '#![deny(missing_docs)]',
      '',
    ].join('\n')
    expect(coverableLines(skeleton)).toBe(0)
    expect(coverableLines(`${skeleton}/// A function.\npub fn tool() {}\n`)).toBe(1)
    expect(coverableLines('pub const NAME: &str = "#![x]";\n')).toBe(1)
  })
})
