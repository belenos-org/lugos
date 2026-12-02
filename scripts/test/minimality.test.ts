// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE5 (plan.md, M10): every test is listed with the faults it alone catches and the exports
// its file alone covers; a test with neither needs a recorded reason.
import { describe, expect, it } from 'vitest'
import { minimality, renderMinimality } from '../lib/minimality.ts'

const report = {
  package: 'demo',
  tests: [
    { file: 'packages/demo/test/usage/add.test.ts', name: 'add > adds' },
    { file: 'packages/demo/test/usage/add.test.ts', name: 'add > adds again' },
    { file: 'packages/demo/test/usage/sub.test.ts', name: 'sub > FR-D1: subtracts' },
    { file: 'packages/demo/test/contracts/port.test.ts', name: 'port > case' },
    { file: 'packages/demo/test/internal/math.test.ts', name: 'math > rounds' },
  ],
  reports: [
    { id: 'add-wrong', outcome: 'caught', failures: ['add > adds'] },
    { id: 'add-twice', outcome: 'caught', failures: ['add > adds', 'add > adds again'] },
    { id: 'hangs', outcome: 'caught', failures: ['(timeout)'] },
    { id: 'missed', outcome: 'survived', failures: [] },
  ],
}
const files = [
  { file: 'packages/demo/test/usage/add.test.ts', uses: ['@lugos/demo add', '@lugos/demo sum'] },
  { file: 'packages/demo/test/usage/sub.test.ts', uses: ['@lugos/demo sub', '@lugos/demo sum'] },
]

describe('minimality', () => {
  it('FR-USE5: given fault reports and the exports each usage file uses, when the report runs, then each test is listed with the faults it alone catches, the exports its file alone covers and an automatic reason, and the tests with none of them are flagged', () => {
    const rows = minimality([report], files)
    expect(rows).toEqual([
      {
        package: 'demo',
        file: 'packages/demo/test/usage/add.test.ts',
        name: 'add > adds',
        faults: ['add-wrong'],
        exports: ['@lugos/demo add'],
      },
      {
        package: 'demo',
        file: 'packages/demo/test/usage/add.test.ts',
        name: 'add > adds again',
        faults: [],
        exports: ['@lugos/demo add'],
      },
      {
        package: 'demo',
        file: 'packages/demo/test/usage/sub.test.ts',
        name: 'sub > FR-D1: subtracts',
        faults: [],
        exports: ['@lugos/demo sub'],
        reason: 'carries FR-D1',
      },
      {
        package: 'demo',
        file: 'packages/demo/test/contracts/port.test.ts',
        name: 'port > case',
        faults: [],
        exports: [],
        reason: 'a contract or conformance case',
      },
      {
        package: 'demo',
        file: 'packages/demo/test/internal/math.test.ts',
        name: 'math > rounds',
        faults: [],
        exports: [],
      },
    ])
    const text = renderMinimality(rows)
    expect(text).toContain(
      '| `demo` | `packages/demo/test/internal/math.test.ts` | math > rounds | — | — | **none** |',
    )
    expect(text).toContain('1 of 5 tests have no fault, no export and no automatic reason')
  })

  it('reads a regression named in a test title as its reason', () => {
    const rows = minimality(
      [
        {
          package: 'demo',
          tests: [
            {
              file: 'packages/demo/test/usage/a.test.ts',
              name: 'a > Regression: M7 judge, F2: stops',
            },
            { file: 'packages/demo/test/usage/a.test.ts', name: 'a > keeps the count (lugos-50a)' },
          ],
          reports: [],
        },
      ],
      [],
    )
    expect(rows.map((row) => row.reason)).toEqual([
      'guards a regression',
      'guards a regression (lugos-50a)',
    ])
  })
})
