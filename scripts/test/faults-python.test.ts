// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG39 (Python part; ADR 0018, section 10): a Python fault catalogue translates the
// reference's. Each entry names the reference fault it translates (or `none`) and either plants a
// source replacement in the package, or gives the reason the reference fault has no counterpart.
// The unittest runs themselves happen in the uv image (`scripts/ci-local.sh faults python <name>`).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { catalogueProblems, type PythonFault, parseUnittestFailures } from '../lib/faults-python.ts'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

function plant(): string {
  root = mkdtempSync(join(tmpdir(), 'lugos-faults-python-'))
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  put('python/tools/src/lugos/tools/__init__.py', 'def double(x):\n    return x * 2\n\nONE = 1\n')
  put('python/core/src/lugos/core/__init__.py', 'def double(x):\n    return x * 2\n')
  put(
    'scripts/faults/tools.json',
    JSON.stringify([
      { id: 'caught-a', file: 'x', find: 'a', replace: 'b', guarantee: 'A.' },
      { id: 'caught-b', file: 'x', find: 'a', replace: 'b', guarantee: 'B.' },
      { id: 'survived-c', file: 'x', find: 'a', replace: 'b', guarantee: 'C.' },
    ]),
  )
  put(
    'docs/context/usage/tools.final.json',
    JSON.stringify({
      reports: [
        { id: 'caught-a', outcome: 'caught' },
        { id: 'caught-b', outcome: 'caught' },
        { id: 'survived-c', outcome: 'survived' },
      ],
    }),
  )
  return root
}

const planted: PythonFault = {
  id: 'double-adds',
  translates: 'caught-a',
  file: 'python/tools/src/lugos/tools/__init__.py',
  find: 'x * 2',
  replace: 'x + 2',
  guarantee: 'double doubles.',
}

describe('catalogueProblems (Python)', () => {
  it('FR-LANG39: given a catalogue that translates or gives a reason for every caught reference fault, with each find text once in the package source, when it is checked, then it has no problem', () => {
    const path = plant()
    const catalogue: PythonFault[] = [
      planted,
      { translates: 'caught-b', reason: 'Python has no such thing.' },
      { ...planted, id: 'one-is-two', translates: 'none', find: 'ONE = 1', replace: 'ONE = 2' },
    ]
    expect(catalogueProblems(path, 'tools', catalogue)).toEqual([])
  })

  it('FR-LANG39: given a caught reference fault neither translated nor given a reason, when the catalogue is checked, then it fails naming the reference fault; a survived reference fault needs neither', () => {
    const path = plant()
    expect(catalogueProblems(path, 'tools', [planted])).toEqual([
      'caught-b: a reference fault the reference tests catch has no translated fault and no reason',
    ])
  })

  it('FR-LANG39: given entries with a find text absent, repeated or outside the package source, an unknown reference id, a reason with a find text, a duplicate id, an empty reason or no guarantee, when the catalogue is checked, then each fails naming the entry', () => {
    const path = plant()
    const catalogue: PythonFault[] = [
      planted,
      { ...planted, id: 'absent', find: 'x * 3' },
      { ...planted, id: 'repeated', find: 'x' },
      { ...planted, id: 'elsewhere', file: 'python/core/src/lugos/core/__init__.py' },
      { ...planted, id: 'unknown', translates: 'no-such-fault' },
      { translates: 'caught-b', reason: 'Because.', find: 'x' },
      { ...planted },
      { translates: 'survived-c', reason: ' ' },
      { ...planted, id: 'silent', guarantee: '' },
    ]
    expect(catalogueProblems(path, 'tools', catalogue)).toEqual([
      'absent: python/tools/src/lugos/tools/__init__.py does not contain its find text',
      'repeated: python/tools/src/lugos/tools/__init__.py contains its find text 2 times, expected once',
      'elsewhere: python/core/src/lugos/core/__init__.py is not under python/tools/src/',
      'unknown: translates no-such-fault, which scripts/faults/tools.json does not list',
      'caught-b: a reason entry plants nothing: it has no id, file, find or replace',
      'double-adds: the id is used twice',
      'survived-c: a reason entry needs a reason',
      'silent: a planted fault states the guarantee it breaks',
      'caught-b: a reference fault the reference tests catch has no translated fault and no reason',
    ])
  })
})

describe('parseUnittestFailures', () => {
  it('FR-LANG39: given the output of a unittest run with failures and errors, when it is parsed, then each failed test is named once as module.Class.test, in order', () => {
    const output = [
      'test_a (tests.unit.test_x.X.test_a) ... ok',
      '======================================================================',
      'FAIL: test_b (tests.unit.test_x.X.test_b)',
      'the docstring title',
      '----------------------------------------------------------------------',
      'Traceback (most recent call last):',
      '======================================================================',
      'ERROR: test_c (tests.usage.test_y.Y.test_c)',
      '----------------------------------------------------------------------',
      '======================================================================',
      'FAIL: test_b (tests.unit.test_x.X.test_b) (case=2)',
      'FAILED (failures=2, errors=1)',
    ].join('\n')
    expect(parseUnittestFailures(output)).toEqual([
      'tests.unit.test_x.X.test_b',
      'tests.usage.test_y.Y.test_c',
    ])
  })
})
