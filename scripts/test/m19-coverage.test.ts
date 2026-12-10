// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRO19 (ADR 0024 §5): the four wave-4 Python packages, `a2ui`, `ag-ui`, `mcp` and `a2a`, are
// held by `py-test` to the coverage the reference holds its own packages to in `vitest.config.ts`:
// 90 % of lines and 85 % of branches (NFR-LANG4). The reference's `elysia` is ported inside
// `python/ag-ui` (ADR 0024 §1), so its coverage is `ag-ui`'s. The thresholds themselves are
// enforced on the real reports by `py-test`; this test checks the registration it reads.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import { PY_COVERAGE_THRESHOLDS, PY_COVERED } from '../lib/python-test.ts'

type Thresholds = { lines: number; branches: number }
type Registration = { covered: readonly string[]; lines: number; branches: number }

/** Python's wave 4: the reference's `elysia` is ported by `python/ag-ui` (ADR 0024 §1). */
const PYTHON_WAVE_4 = ['a2ui', 'ag-ui', 'mcp', 'a2a']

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
 * The problems of Python's coverage registration for wave 4: a package the reference does not
 * cover, a package the list lacks, and a threshold that differs from the reference's.
 */
function coverageProblems(
  reference: { covered: readonly string[]; thresholds: Thresholds },
  registration: Registration,
): string[] {
  const problems: string[] = []
  for (const name of PYTHON_WAVE_4) {
    if (!reference.covered.includes(name)) problems.push(`${name}: not covered by the reference`)
    else if (!registration.covered.includes(name)) problems.push(`python/${name}: not covered`)
  }
  for (const key of ['lines', 'branches'] as const) {
    if (registration[key] !== reference.thresholds[key]) {
      problems.push(
        `python: ${key} threshold ${registration[key]} % is not the reference's ${reference.thresholds[key]} %`,
      )
    }
  }
  return problems
}

const reference = referenceCoverage(readFileSync(join(REPOSITORY, 'vitest.config.ts'), 'utf8'))
const python: Registration = { covered: PY_COVERED, ...PY_COVERAGE_THRESHOLDS }

describe('M19 coverage', () => {
  it('FR-PRO19: given the coverage registration of py-test, when it is read beside vitest.config.ts, then a2ui, ag-ui, mcp and a2a are covered in Python at the reference thresholds, 90 % of lines and 85 % of branches', () => {
    expect(reference.thresholds).toEqual({ lines: 90, branches: 85 })
    expect(
      [...PYTHON_WAVE_4, 'elysia'].filter((name) => !reference.covered.includes(name)),
    ).toEqual([])
    expect(coverageProblems(reference, python)).toEqual([])
  })

  it('FR-PRO19: given a planted Python list without mcp, a planted registration at 80 % of branches and a reference that covers only core, when they are checked, then each miss fails naming its package or threshold', () => {
    const planted = { covered: ['core', 'a2ui', 'ag-ui', 'a2a'], lines: 90, branches: 85 }
    expect(coverageProblems(reference, planted)).toEqual(['python/mcp: not covered'])
    expect(coverageProblems(reference, { ...python, branches: 80 })).toEqual([
      "python: branches threshold 80 % is not the reference's 85 %",
    ])
    expect(
      coverageProblems({ covered: ['core'], thresholds: reference.thresholds }, python),
    ).toEqual([
      'a2ui: not covered by the reference',
      'ag-ui: not covered by the reference',
      'mcp: not covered by the reference',
      'a2a: not covered by the reference',
    ])
  })
})
