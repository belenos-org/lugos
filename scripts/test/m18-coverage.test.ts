// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRT18 (ADR 0021 §2): the six wave-3 packages, `context`, `models` and `governance` in Python
// and in Rust, are held by `py-test` and `rs-test` to the coverage the reference holds its own
// packages to in `vitest.config.ts`: 90 % of lines, and 85 % of branches (Python) or of regions,
// which stand in for branches on Rust 1.85 (NFR-LANG4). The thresholds themselves are enforced on
// the real reports by `py-test` and `rs-test`; this test checks the registrations they read.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import { WAVE_3 } from '../lib/parity.ts'
import { PY_COVERAGE_THRESHOLDS, PY_COVERED } from '../lib/python-test.ts'
import { RS_COVERAGE_THRESHOLDS, RS_COVERED } from '../lib/rust-test.ts'

type Thresholds = { lines: number; branches: number }
type Registration = { covered: readonly string[]; lines: number; branches: number }

/** The packages and thresholds of the reference's `vitest.config.ts`, read from its literals. */
function referenceCoverage(config: string): { covered: string[]; thresholds: Thresholds } {
  const list = /const COVERED = \[([^\]]*)\]/.exec(config)?.[1] ?? ''
  const covered = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '')
  const literal = /const THRESHOLDS = \{ lines: (\d+), branches: (\d+) \}/.exec(config)
  return {
    covered,
    thresholds: { lines: Number(literal?.[1] ?? 0), branches: Number(literal?.[2] ?? 0) },
  }
}

/**
 * The problems of a language's coverage registration for the wave-3 packages: a package the
 * reference covers that the list lacks, and a threshold that differs from the reference's.
 */
function coverageProblems(
  language: string,
  reference: { covered: readonly string[]; thresholds: Thresholds },
  registration: Registration,
): string[] {
  const problems: string[] = []
  for (const name of WAVE_3) {
    if (!reference.covered.includes(name)) problems.push(`${name}: not covered by the reference`)
    else if (!registration.covered.includes(name)) problems.push(`${language}/${name}: not covered`)
  }
  for (const key of ['lines', 'branches'] as const) {
    if (registration[key] !== reference.thresholds[key]) {
      problems.push(
        `${language}: ${key} threshold ${registration[key]} % is not the reference's ${reference.thresholds[key]} %`,
      )
    }
  }
  return problems
}

const reference = referenceCoverage(readFileSync(join(REPOSITORY, 'vitest.config.ts'), 'utf8'))
const python: Registration = { covered: PY_COVERED, ...PY_COVERAGE_THRESHOLDS }
const rust: Registration = {
  covered: RS_COVERED,
  lines: RS_COVERAGE_THRESHOLDS.lines,
  branches: RS_COVERAGE_THRESHOLDS.regions,
}

describe('M18 coverage', () => {
  it('FR-PRT18: given the coverage registrations of py-test and rs-test, when they are read beside vitest.config.ts, then context, models and governance are covered in Python and in Rust at the reference thresholds, 90 % of lines and 85 % of branches or regions', () => {
    expect(reference.thresholds).toEqual({ lines: 90, branches: 85 })
    expect(WAVE_3.filter((name) => !reference.covered.includes(name))).toEqual([])
    expect(coverageProblems('python', reference, python)).toEqual([])
    expect(coverageProblems('rust', reference, rust)).toEqual([])
  })

  it('FR-PRT18: given a planted Python list without governance and a planted Rust registration at 80 % of regions, when they are checked, then each miss fails naming its language and package or threshold', () => {
    const planted = { covered: ['core', 'context', 'models'], lines: 90, branches: 85 }
    expect(coverageProblems('python', reference, planted)).toEqual([
      'python/governance: not covered',
    ])
    expect(coverageProblems('rust', reference, { ...rust, branches: 80 })).toEqual([
      "rust: branches threshold 80 % is not the reference's 85 %",
    ])
    expect(
      coverageProblems('rust', { covered: ['core'], thresholds: reference.thresholds }, rust),
    ).toEqual([
      'context: not covered by the reference',
      'models: not covered by the reference',
      'governance: not covered by the reference',
    ])
  })
})
