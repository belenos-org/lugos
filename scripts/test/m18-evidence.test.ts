// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M18 (ADR 0021). FR-PRT0: the reference does not change. Every covered file
// equals the pin record unless the pin window lists it (the FR-LANG0 check, `checkReference`); the
// window lists no reference file, only the pinned gate tests ADR 0021 §2 names, each amended by an
// M18 task under a maintainer's decisions row (Q4); at exit the pin has moved, as data, so the
// window is empty and wave 3 is registered in full. FR-PRT20: the red-evidence record
// `docs/context/usage/m18-red-evidence.md` has, for each criterion and language, a row naming a
// first test that exists and carries the criterion's ID; while M18 is not in exit only the rows
// that exist are checked. This file is new after the pin, so the record does not cover it.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { REPOSITORY } from '../lib/layout.ts'
import { WAVE_3, waveStatuses } from '../lib/parity.ts'
import { checkReference, isAllowedOutside, type PinWindow, readWindow } from '../lib/pin.ts'
import { PY_COVERED } from '../lib/python-test.ts'
import { RS_COVERED } from '../lib/rust-test.ts'
import { SIZE_TARGETS_PY, SIZE_TARGETS_RS } from '../lib/size-languages.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))

const RECORD = 'docs/context/usage/m18-red-evidence.md'
const ENFORCED = /^(?:in exit|done)\b/i

/** ADR 0021 §2: the pinned gate tests that hold M15's package lists, amended in T1. */
const AMENDED_IN_T1 = [
  'scripts/test/deps-languages.test.ts',
  'scripts/test/licences-languages.test.ts',
  'scripts/test/python-test.test.ts',
  'scripts/test/readme-languages.test.ts',
  'scripts/test/readme-rust.test.ts',
  'scripts/test/rust-test.test.ts',
  'scripts/test/rust-workspace.test.ts',
  'scripts/test/size-languages.test.ts',
  'scripts/test/size-rust.test.ts',
  'scripts/test/usage-languages.test.ts',
]
/** ADR 0021 §2: amended later, once the two `opaque fields:` entries are ported (hitl 60 → 62). */
const AMENDED_LATER = ['scripts/test/parity-wave2.test.ts']

/**
 * The problems of a pin window under FR-PRT0: a listed reference file (an identity under
 * `packages/`, `api/` or `examples/`), a listed file that is not one of ADR 0021 §2's gate tests,
 * and a change that is not an M18 task under a maintainer's row of `decisions`. An entry
 * `OUTSIDE_MILESTONES` allows (that file under that maintainer's row) is accepted as it is.
 */
function windowProblems(window: PinWindow, decisions: string): string[] {
  const problems: string[] = []
  const rows = decisions.split('\n')
  for (const [id, changes] of Object.entries(window)) {
    const outside = changes.filter((change) => isAllowedOutside(id, change))
    for (const { date, decision } of outside) {
      if (!rows.some((line) => line.startsWith(`| ${date} | **${decision}`))) {
        problems.push(`${id}: cites "${decision}", not a maintainer's decisions row`)
      }
    }
    if (outside.length === changes.length) continue
    if (/^(?:packages|api|examples)\//.test(id)) {
      problems.push(`${id}: a reference file, which M18 does not change`)
      continue
    }
    if (![...AMENDED_IN_T1, ...AMENDED_LATER].includes(id)) {
      problems.push(`${id}: not a pinned gate test ADR 0021 §2 names`)
    }
    for (const { task, date, decision } of changes.filter((c) => !isAllowedOutside(id, c))) {
      if (!/^M18 T\d+/.test(task)) problems.push(`${id}: changed by ${task}, not an M18 task`)
      const row = rows.find((line) => line.startsWith(`| ${date} | **${decision}`))
      if (!decision.startsWith('Maintainer:') || row === undefined) {
        problems.push(`${id}: cites "${decision}", not a maintainer's decisions row`)
      }
    }
  }
  return problems
}

/** The languages in which each criterion of M18 has its first red. */
const LANGUAGES: Record<string, readonly string[]> = {
  'FR-PRT0': ['gates'],
  'FR-PRT1': ['gates'],
  'FR-PRT2': ['gates'],
  'FR-PRT3': ['gates'],
  'FR-PRT4': ['gates'],
  'FR-PRT5': ['Python', 'Rust'],
  'FR-PRT6': ['Python', 'Rust'],
  'FR-PRT7': ['Rust'],
  'FR-PRT8': ['Rust'],
  'FR-PRT9': ['Rust'],
  'FR-PRT10': ['Python', 'Rust'],
  'FR-PRT11': ['Python', 'Rust'],
  'FR-PRT12': ['Python', 'Rust'],
  'FR-PRT13': ['Python', 'Rust'],
  'FR-PRT14': ['Python', 'Rust'],
  'FR-PRT15': ['gates'],
  'FR-PRT16': ['Python'],
  'FR-PRT17': ['Python', 'Rust'],
  'FR-PRT18': ['Python', 'Rust'],
  'FR-PRT19': ['Rust'],
  'FR-PRT20': ['gates'],
}

/** A row of the record: its criterion, language and first test, by the record's header. */
type RecordRow = { line: number; criterion: string; language: string; test: string }

/** The rows of every table of the record whose header starts `| Criterion | Language |`. */
function recordRows(markdown: string): RecordRow[] {
  const rows: RecordRow[] = []
  let header: string[] | null = null
  for (const [index, line] of markdown.split('\n').entries()) {
    if (line.startsWith('|---')) continue
    if (!line.startsWith('| ')) {
      header = null
      continue
    }
    const cells = line.slice(2, -2).split(' | ')
    if (header === null) {
      header = cells
      continue
    }
    if (header[0] !== 'Criterion' || header[1] !== 'Language') continue
    const at = header.indexOf('First test')
    rows.push({
      line: index + 1,
      criterion: /^FR-PRT\d+/.exec(cells[0] ?? '')?.[0] ?? cells[0] ?? '',
      language: cells[1] ?? '',
      test: /`([^`]+)`/.exec(cells[at] ?? '')?.[1] ?? '',
    })
  }
  return rows
}

/**
 * The problems of the record's rows: a criterion outside M18, a language its criterion does not
 * name, a test that does not exist or does not carry the criterion's ID; with `complete`, also
 * each criterion and language without a row.
 */
function recordProblems(
  markdown: string,
  readTest: (path: string) => string | null,
  complete: boolean,
): string[] {
  const problems: string[] = []
  const rows = recordRows(markdown)
  for (const { line, criterion, language, test } of rows) {
    const where = `${RECORD}:${line}: ${criterion} (${language})`
    const languages = LANGUAGES[criterion]
    if (languages === undefined) problems.push(`${where}: not a criterion of M18`)
    else if (!languages.includes(language)) problems.push(`${where}: not a language it names`)
    const text = readTest(test)
    if (text === null) problems.push(`${where}: ${test || '(no test)'} does not exist`)
    else if (!text.includes(`${criterion}:`)) problems.push(`${where}: ${test} lacks ${criterion}`)
  }
  if (complete) {
    for (const [criterion, languages] of Object.entries(LANGUAGES)) {
      for (const language of languages) {
        if (!rows.some((row) => row.criterion === criterion && row.language === language)) {
          problems.push(`${RECORD}: no row for ${criterion} (${language})`)
        }
      }
    }
  }
  return problems
}

const readTest = (path: string) => (path !== '' && exists(path) ? read(path) : null)
const m18 = () => waveStatuses(read('docs/context/plan.md')).m18 ?? ''

describe('M18 evidence', () => {
  it('FR-PRT0: given the tree at an M18 commit, when FR-LANG0 runs, then no file under typescript/ differs from the pin, the only changed pinned gate tests are those the pin window lists, each an M18 task citing a maintainer decisions row, and at exit the window is empty and wave 3 is registered in every language', async () => {
    expect(await checkReference(REPOSITORY)).toEqual([])
    const window = readWindow(REPOSITORY)
    const decisions = read('docs/context/decisions.md')
    expect(windowProblems(window, decisions)).toEqual([])
    if (ENFORCED.test(m18())) {
      expect(window).toEqual({})
      for (const name of WAVE_3) {
        for (const language of ['python', 'rust']) {
          expect(exists(`${language}/${name}`), `${language}/${name}`).toBe(true)
        }
        expect(PY_COVERED, name).toContain(name)
        expect(RS_COVERED, name).toContain(name)
        expect(SIZE_TARGETS_PY[name], name).toBeGreaterThan(0)
        expect(SIZE_TARGETS_RS[name], name).toBeGreaterThan(0)
      }
    } else {
      const listed = Object.keys(window).sort()
      expect(listed.filter((id) => AMENDED_IN_T1.includes(id))).toEqual(AMENDED_IN_T1)
    }

    // Planted windows: a reference file, a file ADR 0021 §2 does not name, an agent's row.
    const change = { task: 'M18 T1', date: '7 Dec', decision: 'Maintainer: M18 approved' }
    expect(windowProblems({ 'scripts/test/size-rust.test.ts': [change] }, decisions)).toEqual([])
    expect(
      windowProblems(
        {
          'packages/core/src/a.ts': [change],
          'scripts/test/pin-window.test.ts': [change],
          'scripts/test/size-rust.test.ts': [
            { ...change, decision: '(agent) M18 proposed' },
            { ...change, task: 'M16 J-1' },
          ],
        },
        decisions,
      ),
    ).toEqual([
      'packages/core/src/a.ts: a reference file, which M18 does not change',
      'scripts/test/pin-window.test.ts: not a pinned gate test ADR 0021 §2 names',
      'scripts/test/size-rust.test.ts: cites "(agent) M18 proposed", not a maintainer\'s decisions row',
      'scripts/test/size-rust.test.ts: changed by M16 J-1, not an M18 task',
    ])
    // The one entry outside M18 the maintainer allowed (decisions, 7 Dec, "Maintainer: documents
    // may name other frameworks"): that file, that row, nothing else.
    const named = {
      task: 'lugos-gx9',
      date: '7 Dec',
      decision: 'Maintainer: documents may name other frameworks',
    }
    expect(windowProblems({ 'scripts/test/m15-evidence.test.ts': [named] }, decisions)).toEqual([])
    expect(
      windowProblems(
        {
          'scripts/test/m15-evidence.test.ts': [{ ...named, decision: 'Maintainer: M18 approved' }],
          'scripts/test/m14-evidence.test.ts': [named],
        },
        decisions,
      ),
    ).toEqual([
      'scripts/test/m15-evidence.test.ts: not a pinned gate test ADR 0021 §2 names',
      'scripts/test/m15-evidence.test.ts: changed by lugos-gx9, not an M18 task',
      'scripts/test/m14-evidence.test.ts: not a pinned gate test ADR 0021 §2 names',
      'scripts/test/m14-evidence.test.ts: changed by lugos-gx9, not an M18 task',
    ])
  })

  it('FR-PRT20: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M18 in one of its languages and a test that exists and carries its ID, and at exit every criterion has a row in each of its languages', () => {
    expect(exists(RECORD)).toBe(true)
    const ids = parseMilestones(read('docs/context/plan.md'), 18).find(
      (milestone) => milestone.name === 'M18',
    )?.ids
    expect(Object.keys(LANGUAGES)).toEqual(ids)
    const record = read(RECORD)
    expect(recordRows(record).length).toBeGreaterThan(0)
    expect(recordProblems(record, readTest, ENFORCED.test(m18()))).toEqual([])

    const planted = [
      '| Criterion | Language | First test | What was missing | Base | First failing assertion |',
      '|---|---|---|---|---|---|',
      '| FR-PRT1 | gates | `scripts/test/parity-wave3.test.ts` | x | `0` | y |',
      '| FR-PRT2 | gates | `scripts/test/no-such.test.ts` | x | `0` | y |',
      '| FR-PRT3 | gates | `scripts/test/size-rust.test.ts` | x | `0` | y |',
      '| FR-PRT7 | Python | `scripts/test/parity-wave3.test.ts` | x | `0` | y |',
      '| FR-PRT99 | gates | `scripts/test/parity-wave3.test.ts` | x | `0` | y |',
      '',
    ].join('\n')
    const problems = recordProblems(planted, readTest, true)
    expect(problems.slice(0, 5)).toEqual([
      `${RECORD}:4: FR-PRT2 (gates): scripts/test/no-such.test.ts does not exist`,
      `${RECORD}:5: FR-PRT3 (gates): scripts/test/size-rust.test.ts lacks FR-PRT3`,
      `${RECORD}:6: FR-PRT7 (Python): not a language it names`,
      `${RECORD}:6: FR-PRT7 (Python): scripts/test/parity-wave3.test.ts lacks FR-PRT7`,
      `${RECORD}:7: FR-PRT99 (gates): not a criterion of M18`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-PRT0 (gates)`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-PRT1 (gates)`)
  })
})
