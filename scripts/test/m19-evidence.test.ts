// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M19 (ADR 0024). FR-PRO0: the reference does not change. Every covered file equals
// the pin record unless the pin window lists it (the FR-LANG0 check, `checkReference`); the window
// lists no reference file, only the nine pinned gate tests ADR 0024 §5 names, each amended by an M19
// task under a maintainer's decisions row (Q3; `readme-languages.test.ts` and
// `m18-evidence.test.ts`, which `OUTSIDE_MILESTONES` maps to other rows, pass through FR-PRT0 as
// narrowed in M19 T1). Once M19 is in exit, Python's wave 4 is exactly `a2ui`, `ag-ui`, `mcp` and
// `a2a`, registered and named by every amended gate test, the Rust map keeps its out-of-scope rows
// (five until M22, then those of `a2ui`, `ag-ui` and `elysia`, amended in M22 T1), and the window is either exactly those gate tests (the window's last commit *X*) or empty,
// once the pin has moved to *X* as data; the pin record's suite gains no wave key, since wave 4 has
// no `each` or dynamic entry. A commit cannot name its own hash, so the move itself is checked by
// the `pin` stage against git. FR-PRO20: the red-evidence record
// `docs/context/usage/m19-red-evidence.md` has, for each criterion, a row naming a first test that
// exists and carries the criterion's ID, its base commit and its first failing assertion; while M19
// is not in exit only the rows that exist are checked, and at exit every criterion has a row in each
// of its languages and the record holds its "Checked in T10" section. This file is new after the
// pin `056c8083`; the record of the M19 pin covers it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { countedTitles } from '../lib/criteria-languages.ts'
import { REPOSITORY } from '../lib/layout.ts'
import {
  presentWave4,
  WAVE_1,
  WAVE_2,
  WAVE_3,
  WAVE_4,
  WAVE_5,
  waveStatuses,
} from '../lib/parity.ts'
import {
  checkReference,
  isAllowedOutside,
  type PinWindow,
  readPin,
  readPinRecord,
  readWindow,
} from '../lib/pin.ts'
import { PY_COVERED } from '../lib/python-test.ts'
import { SIZE_TARGETS_PY, SIZE_TRIPWIRES_PY } from '../lib/size-languages.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))
const ENFORCED = /^(?:in exit|done)\b/i
const RECORD = 'docs/context/usage/m19-red-evidence.md'

/** ADR 0024 §5: the nine pinned gate tests M19 amends through the window. */
const AMENDED = [
  'scripts/test/deps-languages.test.ts',
  'scripts/test/licences-languages.test.ts',
  'scripts/test/m18-evidence.test.ts',
  'scripts/test/parity-wave3.test.ts',
  'scripts/test/parity.test.ts',
  'scripts/test/python-test.test.ts',
  'scripts/test/readme-languages.test.ts',
  'scripts/test/size-languages.test.ts',
  'scripts/test/usage-languages.test.ts',
]
/** The amended gate tests that hold a wave-4 literal of Python package names (ADR 0024 §5). */
const LITERALS = [
  'scripts/test/deps-languages.test.ts',
  'scripts/test/licences-languages.test.ts',
  'scripts/test/python-test.test.ts',
  'scripts/test/readme-languages.test.ts',
  'scripts/test/size-languages.test.ts',
  'scripts/test/usage-languages.test.ts',
]
/** Python's wave 4 at exit: `elysia` is ported by `python/ag-ui/tests` (ADR 0024 §1). */
const PYTHON_WAVE_4 = ['a2ui', 'ag-ui', 'mcp', 'a2a']
const MILESTONE = /^M19 T\d+/
const LATER = /^M(?:[2-9]\d|1\d\d)\b/

/**
 * The problems of a pin window under FR-PRO0: a listed reference file (an identity under
 * `packages/`, `api/` or `examples/`); a listed file that is not one of ADR 0024 §5's gate tests; a
 * change that is not an M19 task, or one under a row that is not a maintainer's. An entry that
 * `OUTSIDE_MILESTONES` allows (that file under that maintainer's row), and an entry of a later
 * milestone under a maintainer's row, are accepted as they are.
 */
function windowProblems(window: PinWindow, decisions: string): string[] {
  const problems: string[] = []
  const rows = decisions.split('\n')
  const isMaintainerRow = (date: string, decision: string) =>
    decision.startsWith('Maintainer:') &&
    rows.some((line) => line.startsWith(`| ${date} | **${decision}`))
  for (const [id, changes] of Object.entries(window)) {
    for (const { task, date, decision } of changes) {
      if (isAllowedOutside(id, { task, date, decision }) || LATER.test(task)) {
        if (!isMaintainerRow(date, decision)) {
          problems.push(`${id}: cites "${decision}", not a maintainer's decisions row`)
        }
        continue
      }
      if (/^(?:packages|api|examples)\//.test(id)) {
        problems.push(`${id}: a reference file, which M19 does not change`)
        continue
      }
      if (!AMENDED.includes(id)) problems.push(`${id}: not a pinned gate test ADR 0024 §5 names`)
      if (!MILESTONE.test(task)) problems.push(`${id}: changed by ${task}, not an M19 task`)
      if (!isMaintainerRow(date, decision)) {
        problems.push(`${id}: cites "${decision}", not a maintainer's decisions row`)
      }
    }
  }
  return problems
}

/** The package directories of Python: those holding `pyproject.toml`. */
const pythonPackages = () =>
  readdirSync(join(REPOSITORY, 'python'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && exists(`python/${entry.name}/pyproject.toml`))
    .map((entry) => entry.name)
    .sort()

/** What `wave4Problems` reads, so that a test can plant a case. */
type Wave4Tree = {
  wave4: readonly string[]
  packages: () => string[]
  present: () => string[]
  read: (path: string) => string
}
const REAL_TREE: Wave4Tree = {
  wave4: WAVE_4,
  packages: pythonPackages,
  present: () => presentWave4(REPOSITORY),
  read,
}

/**
 * The problems of the wave-4 set at exit: `WAVE_4` is not the five reference packages; Python's
 * packages beyond waves 1 to 3 are not exactly `a2ui`, `ag-ui`, `mcp` and `a2a`; an amended gate
 * test holds no wave-4 literal (`presentWave4(…)`, or a `const wave4 = { … }` of size targets whose
 * keys are those four); the Rust map lacks the out-of-scope row of `a2ui` (`mcp` and `a2a`
 * left the list when M22 ported them to Rust, amended in M22 T1, then `ag-ui` and `elysia` in M23,
 * amended in M23 T1).
 */
function wave4Problems(tree: Wave4Tree = REAL_TREE): string[] {
  const problems: string[] = []
  const same = (a: readonly string[], b: readonly string[]) =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
  if (JSON.stringify(tree.wave4) !== JSON.stringify(['a2ui', 'ag-ui', 'elysia', 'mcp', 'a2a'])) {
    problems.push(`WAVE_4 is ${JSON.stringify(tree.wave4)}`)
  }
  const earlier = new Set([...WAVE_1, ...WAVE_2, ...WAVE_3])
  // M23's fastapi is wave 5 (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved").
  const wave4 = tree
    .packages()
    .filter((name) => !earlier.has(name) && !WAVE_5.python.includes(name))
  if (!same(wave4, PYTHON_WAVE_4)) problems.push(`python/: wave 4 holds ${wave4.sort().join(', ')}`)
  if (!same(tree.present(), PYTHON_WAVE_4)) {
    problems.push(`presentWave4 gives ${tree.present().join(', ')}`)
  }
  for (const path of LITERALS) {
    const text = tree.read(path)
    const literal = /const wave4 = \{([^}]*)\}/.exec(text)?.[1]
    if (literal !== undefined) {
      const keys = [...literal.matchAll(/'?([\w-]+)'?:/g)].map((match) => match[1] ?? '')
      if (!same(keys, PYTHON_WAVE_4)) {
        problems.push(`${path}: the wave-4 literal holds ${keys.join(', ')}`)
      }
    } else if (!text.includes('presentWave4(')) {
      problems.push(`${path}: no wave-4 literal`)
    }
  }
  const rust = tree.read('conformance/parity/rust.md')
  // mcp and a2a leave the list: Rust ports them in M22, row by row (amended in M22 T1, ADR 0027 §7;
  // decisions, 11 Dec, "Maintainer: M22 approved").
  // So do ag-ui and elysia, which M23 ports (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
  for (const name of ['a2ui']) {
    if (
      !new RegExp(`^\\| \`packages/${name}\` \\| 0 / \\d+ \\| "\\*": out-of-scope \\|$`, 'm').test(
        rust,
      )
    ) {
      problems.push(`conformance/parity/rust.md: no out-of-scope row for packages/${name}`)
    }
  }
  return problems
}

/**
 * The languages in which each criterion of M19 has its first red: `gates` for a gate test under
 * `scripts/test/`, `python` for a Python test.
 */
const LANGUAGES: Record<string, readonly string[]> = {
  'FR-PRO0': ['gates'],
  'FR-PRO1': ['gates'],
  'FR-PRO2': ['gates'],
  'FR-PRO3': ['gates'],
  'FR-PRO4': ['gates'],
  'FR-PRO5': ['python'],
  'FR-PRO6': ['python'],
  'FR-PRO7': ['python'],
  'FR-PRO8': ['gates'],
  'FR-PRO9': ['python'],
  'FR-PRO10': ['python'],
  'FR-PRO11': ['python'],
  'FR-PRO12': ['python'],
  'FR-PRO13': ['python'],
  'FR-PRO14': ['python'],
  'FR-PRO15': ['python'],
  'FR-PRO16': ['python'],
  'FR-PRO17': ['python'],
  'FR-PRO18': ['python'],
  'FR-PRO19': ['gates'],
  'FR-PRO20': ['gates'],
  'FR-PRO21': ['python'],
  'FR-PRO22': ['python'],
}

/** A row of the record: its criterion, language, first test, base and first failing assertion. */
type RecordRow = {
  line: number
  criterion: string
  language: string
  test: string
  base: string
  assertion: string
}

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
    const cell = (name: string) => cells[header?.indexOf(name) ?? -1] ?? ''
    rows.push({
      line: index + 1,
      criterion: /^FR-PRO\d+/.exec(cells[0] ?? '')?.[0] ?? cells[0] ?? '',
      language: cells[1] ?? '',
      test: /`([^`]+)`/.exec(cell('First test'))?.[1] ?? '',
      base: cell('Base'),
      assertion: cell('First failing assertion').trim(),
    })
  }
  return rows
}

/**
 * The problems of the record's rows: a criterion outside M19, a language its criterion does not
 * name, a test that does not exist or does not carry the criterion's ID, a base that is not a
 * commit, no first failing assertion; with `complete`, also each criterion and language without a
 * row, and no "Checked in T10" section.
 */
function recordProblems(
  markdown: string,
  readTest: (path: string) => string | null,
  complete: boolean,
): string[] {
  const problems: string[] = []
  const rows = recordRows(markdown)
  for (const { line, criterion, language, test, base, assertion } of rows) {
    const where = `${RECORD}:${line}: ${criterion} (${language})`
    const languages = LANGUAGES[criterion]
    if (languages === undefined) problems.push(`${where}: not a criterion of M19`)
    else if (!languages.includes(language)) problems.push(`${where}: not a language it names`)
    const text = readTest(test)
    if (text === null) problems.push(`${where}: ${test || '(no test)'} does not exist`)
    else if (!text.includes(`${criterion}:`)) problems.push(`${where}: ${test} lacks ${criterion}`)
    if (!/^`[0-9a-f]{7,40}`$/.test(base)) {
      problems.push(`${where}: base ${base || '(none)'} is not a commit`)
    }
    if (assertion === '') problems.push(`${where}: no first failing assertion`)
  }
  if (complete) {
    for (const [criterion, languages] of Object.entries(LANGUAGES)) {
      for (const language of languages) {
        if (!rows.some((row) => row.criterion === criterion && row.language === language)) {
          problems.push(`${RECORD}: no row for ${criterion} (${language})`)
        }
      }
    }
    if (!markdown.split('\n').includes('## Checked in T10')) {
      problems.push(`${RECORD}: no "Checked in T10" section`)
    }
  }
  return problems
}

const readTest = (path: string) => (path !== '' && exists(path) ? read(path) : null)
const m19 = () => waveStatuses(read('docs/context/plan.md')).m19 ?? ''

describe('M19 evidence', () => {
  it('FR-PRO0: given the tree at each M19 commit, when FR-LANG0, the spec-suite test and the narrowed FR-PRT0 run, then no file under typescript/ differs from the pin, the only changed pinned gate tests are the nine the pin window lists, each an M19 task citing a maintainer decisions row, and at exit Python’s wave 4 is exactly a2ui, ag-ui, mcp and a2a in every amended gate test, the Rust map keeps its out-of-scope row for a2ui, and the window is either exactly those nine or empty after the data-only pin move', async () => {
    expect(await checkReference(REPOSITORY)).toEqual([])
    const window = readWindow(REPOSITORY)
    const decisions = read('docs/context/decisions.md')
    expect(windowProblems(window, decisions)).toEqual([])
    const ours = Object.keys(window)
      .filter((id) => window[id]?.some((change) => MILESTONE.test(change.task)))
      .sort()
    if (ENFORCED.test(m19())) {
      // The window's last commit X holds the nine; the move to X, data only, empties it.
      expect([[], AMENDED]).toContainEqual(ours)
      const record = readPinRecord(REPOSITORY, readPin(REPOSITORY))
      expect(Object.keys(record.meta.suite.waves).sort()).not.toContain('4')
      expect(wave4Problems()).toEqual([])
      for (const name of PYTHON_WAVE_4) {
        expect(PY_COVERED, name).toContain(name)
        expect(SIZE_TARGETS_PY[name], name).toBeGreaterThan(0)
        expect(SIZE_TRIPWIRES_PY[name], name).toBeGreaterThan(0)
      }
    } else {
      expect(ours).toEqual(AMENDED)
    }

    // A planted wave-4 set: an elysia distribution, no a2a, a size literal without mcp, a gate
    // test with no wave-4 literal, a Rust map that lost its a2ui row (its mcp row until M22, its
    // ag-ui row until M23; amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const planted: Wave4Tree = {
      ...REAL_TREE,
      packages: () => [
        ...WAVE_1,
        ...WAVE_2,
        ...WAVE_3,
        'a2ui',
        'ag-ui',
        'elysia',
        'mcp',
        'fastapi',
      ],
      present: () => ['a2ui', 'ag-ui', 'mcp'],
      read: (path) =>
        path === 'scripts/test/size-languages.test.ts'
          ? "const wave4 = { a2ui: 700, 'ag-ui': 1900, a2a: 850 }"
          : path === 'scripts/test/usage-languages.test.ts'
            ? 'const wave4 = []'
            : path === 'conformance/parity/rust.md'
              ? read(path).replace(/^\| `packages\/a2ui` .*\n/m, '')
              : path.endsWith('.test.ts')
                ? 'presentWave4(ROOT)'
                : read(path),
    }
    expect(wave4Problems(planted)).toEqual([
      'python/: wave 4 holds a2ui, ag-ui, elysia, mcp',
      'presentWave4 gives a2ui, ag-ui, mcp',
      'scripts/test/size-languages.test.ts: the wave-4 literal holds a2ui, ag-ui, a2a',
      'scripts/test/usage-languages.test.ts: no wave-4 literal',
      'conformance/parity/rust.md: no out-of-scope row for packages/a2ui',
    ])

    // Planted windows: a reference file, a file ADR 0024 §5 does not name, an agent's row, an
    // M18 task; a later milestone's entry under a maintainer's row is accepted.
    const change = { task: 'M19 T1', date: '10 Dec', decision: 'Maintainer: M19 approved' }
    expect(
      windowProblems(
        {
          'scripts/test/parity-wave3.test.ts': [change],
          'scripts/test/m18-evidence.test.ts': [change],
          'scripts/test/size-rust.test.ts': [{ ...change, task: 'M20 T1' }],
        },
        decisions,
      ),
    ).toEqual([])
    expect(
      windowProblems(
        {
          'packages/mcp/src/index.ts': [change],
          'scripts/test/size-rust.test.ts': [change],
          'scripts/test/parity.test.ts': [
            { ...change, decision: '(agent) M19 proposed: the Python protocol ports' },
            { ...change, task: 'M18 T1' },
          ],
          'scripts/test/rust-test.test.ts': [
            { ...change, task: 'M20 T1', decision: '(agent) M19 proposed' },
          ],
        },
        decisions,
      ),
    ).toEqual([
      'packages/mcp/src/index.ts: a reference file, which M19 does not change',
      'scripts/test/size-rust.test.ts: not a pinned gate test ADR 0024 §5 names',
      'scripts/test/parity.test.ts: cites "(agent) M19 proposed: the Python protocol ports", not a maintainer\'s decisions row',
      'scripts/test/parity.test.ts: changed by M18 T1, not an M19 task',
      'scripts/test/rust-test.test.ts: cites "(agent) M19 proposed", not a maintainer\'s decisions row',
    ])
  })

  it('counts a Python title for an M19 criterion, since the specification names python as its one implementation (A3)', () => {
    const plan = read('docs/context/plan.md')
    const title = 'FR-PRO5: given the a2ui entries, when Python tests run, then …'
    expect(countedTitles(plan, [{ language: 'python', title }])).toEqual([title])
    expect(countedTitles(plan, [{ language: 'rust', title }])).toEqual([])
  })

  it('FR-PRO20: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M19 in one of its languages, a test that exists and carries its ID, the commit it started from and its first failing assertion, and at exit every criterion has a row in each of its languages and the record has its "Checked in T10" section', () => {
    expect(exists(RECORD)).toBe(true)
    const ids = parseMilestones(read('docs/context/plan.md'), 19).find(
      (milestone) => milestone.name === 'M19',
    )?.ids
    expect(Object.keys(LANGUAGES)).toEqual(ids)
    const record = read(RECORD)
    expect(recordRows(record).length).toBeGreaterThan(0)
    expect(recordProblems(record, readTest, ENFORCED.test(m19()))).toEqual([])

    const planted = [
      '| Criterion | Language | First test | What was missing | Base | First failing assertion |',
      '|---|---|---|---|---|---|',
      '| FR-PRO1 | gates | `scripts/test/parity-wave4.test.ts` | x | `8bac2d53` | y |',
      '| FR-PRO2 | gates | `scripts/test/no-such.test.ts` | x | `8bac2d53` | y |',
      '| FR-PRO3 | gates | `scripts/test/size-rust.test.ts` | x | `8bac2d53` | y |',
      '| FR-PRO5 | gates | `scripts/test/parity-wave4.test.ts` | x | `8bac2d53` | y |',
      '| FR-PRO99 | gates | `scripts/test/parity-wave4.test.ts` | x | `8bac2d53` | y |',
      '| FR-PRO4 | gates | `scripts/test/conformance/wave4.test.ts` | x | `HEAD` |  |',
      '',
      'A paragraph ends the table; a row after it without a header is not read.',
      '',
      '| FR-PRO6 | python | `no/such/test.py` | x | `8bac2d53` | y |',
      '',
    ].join('\n')
    const problems = recordProblems(planted, readTest, true)
    expect(problems.slice(0, 8)).toEqual([
      `${RECORD}:4: FR-PRO2 (gates): scripts/test/no-such.test.ts does not exist`,
      `${RECORD}:5: FR-PRO3 (gates): scripts/test/size-rust.test.ts lacks FR-PRO3`,
      `${RECORD}:6: FR-PRO5 (gates): not a language it names`,
      `${RECORD}:6: FR-PRO5 (gates): scripts/test/parity-wave4.test.ts lacks FR-PRO5`,
      `${RECORD}:7: FR-PRO99 (gates): not a criterion of M19`,
      `${RECORD}:7: FR-PRO99 (gates): scripts/test/parity-wave4.test.ts lacks FR-PRO99`,
      `${RECORD}:8: FR-PRO4 (gates): base \`HEAD\` is not a commit`,
      `${RECORD}:8: FR-PRO4 (gates): no first failing assertion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-PRO0 (gates)`)
    expect(problems).toContain(`${RECORD}: no row for FR-PRO6 (python)`)
    expect(problems).toContain(`${RECORD}: no "Checked in T10" section`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-PRO1 (gates)`)
    expect(recordProblems(planted, readTest, false)).toEqual(problems.slice(0, 8))
  })
})
