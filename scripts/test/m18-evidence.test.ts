// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M18 (ADR 0021). FR-PRT0: the reference does not change. Every covered file
// equals the pin record unless the pin window lists it (the FR-LANG0 check, `checkReference`); the
// window lists no reference file, only the pinned gate tests ADR 0021 §2 names, each amended by an
// M18 task under a maintainer's decisions row (Q4). Once M18 is in exit, wave 3 is registered in
// full and is exactly `context`, `models` and `governance` in each language and in every amended
// gate test; the window is either exactly those gate tests, in the window's last commit *X*, whose
// pin is still the record of M16 (no wave-3 counts), or empty, once the pin has moved to *X* as
// data and its record holds the spec suite's wave-3 counts. The judgment's corrections may then
// reopen the window under a row of the judgment's, for any pinned gate test, until the next move. A
// commit cannot name its own hash, so the move itself is checked by the `pin` stage against git.
// FR-PRT0 is narrowed to M18 (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19
// approved"): the window may hold no M18 change; an entry of a later milestone is allowed under a
// maintainer's decisions row, as FR-FU17 allows M18's; and the wave-3 set ignores wave 4.
// FR-PRT20: the red-evidence record
// `docs/context/usage/m18-red-evidence.md` has, for each criterion and language, a row naming a
// first test that exists and carries the criterion's ID, its base commit and its first failing
// assertion; while M18 is not in exit only the rows that exist are checked, and at exit the record
// also holds its "Checked in T11" section. This file is new after the pin `90685289`; the record of
// the M18 pin covers it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { REPOSITORY } from '../lib/layout.ts'
import {
  presentWave3,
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
 * A change of the judgment's corrections (T12), which reopen the window after the move to the M18
 * pin (maintainer, 7 Dec, "M18 judgment: m18-evidence amended through the window").
 */
const JUDGMENT = /^M18 judgment corrections\b/
/**
 * The rows a judgment correction cites (maintainer, 8 Dec, "M18 judgment: exemption tied to its
 * rows").
 */
const JUDGMENT_ROW = 'Maintainer: M18 judgment:'
/** A task of a milestone after M18, whose entries FR-PRT0 leaves to that milestone's evidence. */
const LATER_MILESTONE = /^M(?:19|[2-9]\d|1\d\d)\b/

/**
 * The problems of a pin window under FR-PRT0: a listed reference file (an identity under
 * `packages/`, `api/` or `examples/`), a listed file that is not one of ADR 0021 §2's gate tests
 * unless only the judgment's corrections change it, and a change that is not an M18 task under a
 * maintainer's row of `decisions` or one of the judgment's corrections under a row of the
 * judgment. An entry `OUTSIDE_MILESTONES` allows (that file under that maintainer's row) is
 * accepted as it is.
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
    const later = changes.filter(
      (change) => !isAllowedOutside(id, change) && LATER_MILESTONE.test(change.task),
    )
    for (const { date, decision } of later) {
      const row = rows.some((line) => line.startsWith(`| ${date} | **${decision}`))
      if (!decision.startsWith('Maintainer:') || !row) {
        problems.push(`${id}: cites "${decision}", not a maintainer's decisions row`)
      }
    }
    const rest = changes.filter(
      (change) => !isAllowedOutside(id, change) && !LATER_MILESTONE.test(change.task),
    )
    if (rest.length === 0) continue
    if (/^(?:packages|api|examples)\//.test(id)) {
      problems.push(`${id}: a reference file, which M18 does not change`)
      continue
    }
    const judgment = rest.every(({ task }) => JUDGMENT.test(task))
    if (!judgment && ![...AMENDED_IN_T1, ...AMENDED_LATER].includes(id)) {
      problems.push(`${id}: not a pinned gate test ADR 0021 §2 names`)
    }
    for (const { task, date, decision } of rest) {
      if (!/^M18 T\d+/.test(task) && !JUDGMENT.test(task)) {
        problems.push(`${id}: changed by ${task}, not an M18 task`)
      }
      const row = rows.find((line) => line.startsWith(`| ${date} | **${decision}`))
      if (!decision.startsWith('Maintainer:') || row === undefined) {
        problems.push(`${id}: cites "${decision}", not a maintainer's decisions row`)
      } else if (JUDGMENT.test(task) && !decision.startsWith(JUDGMENT_ROW)) {
        problems.push(
          `${id}: a judgment correction under "${decision}", not a "${JUDGMENT_ROW}" row`,
        )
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
      criterion: /^FR-PRT\d+/.exec(cells[0] ?? '')?.[0] ?? cells[0] ?? '',
      language: cells[1] ?? '',
      test: /`([^`]+)`/.exec(cell('First test'))?.[1] ?? '',
      base: cell('Base'),
      assertion: cell('First failing assertion').trim(),
    })
  }
  return rows
}

/**
 * The problems of the record's rows: a criterion outside M18, a language its criterion does not
 * name, a test that does not exist or does not carry the criterion's ID, a base that is not a
 * commit, no first failing assertion; with `complete`, also each criterion and language without a
 * row, and no "Checked in T11" section.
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
    if (languages === undefined) problems.push(`${where}: not a criterion of M18`)
    else if (!languages.includes(language)) problems.push(`${where}: not a language it names`)
    const text = readTest(test)
    if (text === null) problems.push(`${where}: ${test || '(no test)'} does not exist`)
    else if (!text.includes(`${criterion}:`)) problems.push(`${where}: ${test} lacks ${criterion}`)
    if (!/^`[0-9a-f]{7,40}`$/.test(base))
      problems.push(`${where}: base ${base || '(none)'} is not a commit`)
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
    if (!markdown.split('\n').includes('## Checked in T11')) {
      problems.push(`${RECORD}: no "Checked in T11" section`)
    }
  }
  return problems
}

/** The spec suite's per-package counts, as `conformance/spec-suite.json` holds them. */
type SpecSuite = { counts: Record<string, { each: number; dynamic: number }> }

/** The package directories of a language: those holding `pyproject.toml` or `Cargo.toml`. */
function packagesOf(language: 'python' | 'rust'): string[] {
  const manifest = language === 'python' ? 'pyproject.toml' : 'Cargo.toml'
  return readdirSync(join(REPOSITORY, language), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && exists(`${language}/${entry.name}/${manifest}`))
    .map((entry) => entry.name)
    .sort()
}

/** What `wave3Problems` reads, so that a test can plant a case. */
type Wave3Tree = {
  wave3: readonly string[]
  packagesOf: (language: 'python' | 'rust') => string[]
  presentWave3: (language: 'python' | 'rust') => string[]
  read: (path: string) => string
}
const REAL_TREE: Wave3Tree = {
  wave3: WAVE_3,
  packagesOf,
  presentWave3: (language) => presentWave3(REPOSITORY, language),
  read,
}

/**
 * The problems of the wave-3 set at exit: `WAVE_3` is not exactly `context`, `models` and
 * `governance`; a language's packages outside waves 1, 2, 4 and 5 are not exactly `WAVE_3` (wave 5
 * since M23; amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved"); an amended
 * gate test whose wave-3 literal (`presentWave3(…)`, or a `const wave3 = { … }` of size targets)
 * is not `WAVE_3`.
 */
function wave3Problems(tree: Wave3Tree = REAL_TREE): string[] {
  const { wave3: WAVE_3, packagesOf, presentWave3, read } = tree
  const problems: string[] = []
  const same = (a: readonly string[], b: readonly string[]) =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
  if (JSON.stringify(WAVE_3) !== JSON.stringify(['context', 'models', 'governance'])) {
    problems.push(`WAVE_3 is ${JSON.stringify(WAVE_3)}`)
  }
  const earlier = new Set([...WAVE_1, ...WAVE_2])
  const later = [...WAVE_4, ...WAVE_5.python, ...WAVE_5.rust]
  for (const language of ['python', 'rust'] as const) {
    const wave3 = packagesOf(language).filter((name) => !earlier.has(name) && !later.includes(name))
    if (!same(wave3, WAVE_3)) {
      problems.push(`${language}/: wave 3 holds ${[...wave3].sort().join(', ')}`)
    }
    const present = presentWave3(language)
    if (JSON.stringify(present) !== JSON.stringify(WAVE_3)) {
      problems.push(`presentWave3(${language}) gives ${present.join(', ')}`)
    }
  }
  for (const path of AMENDED_IN_T1) {
    const text = read(path)
    const literal = /const wave3 = \{([^}]*)\}/.exec(text)?.[1]
    if (literal !== undefined) {
      const keys = [...literal.matchAll(/([\w-]+):/g)].map((match) => match[1] ?? '')
      const wave3 = keys.filter((name) => !earlier.has(name))
      if (JSON.stringify(wave3) !== JSON.stringify(WAVE_3)) {
        problems.push(`${path}: the wave-3 literal holds ${wave3.join(', ')}`)
      }
    } else if (!text.includes('presentWave3(')) {
      problems.push(`${path}: no wave-3 literal`)
    }
  }
  return problems
}

const readTest = (path: string) => (path !== '' && exists(path) ? read(path) : null)
const m18 = () => waveStatuses(read('docs/context/plan.md')).m18 ?? ''

describe('M18 evidence', () => {
  it('FR-PRT0: given the tree at an M18 commit, when FR-LANG0 runs, then no file under typescript/ differs from the pin, the only changed pinned gate tests are those the pin window lists, each an M18 task citing a maintainer decisions row (an entry of a later milestone under a maintainer decisions row is allowed: maintainer, 10 Dec, "M19 approved"), and at exit wave 3 is exactly context, models and governance, registered in every language and in every amended gate test, and the window is either exactly those gate tests under a pin record without wave 3 (the last commit of the window) or empty under a pin record holding the wave-3 counts of the spec suite (after the data-only move)', async () => {
    expect(await checkReference(REPOSITORY)).toEqual([])
    const window = readWindow(REPOSITORY)
    const decisions = read('docs/context/decisions.md')
    expect(windowProblems(window, decisions)).toEqual([])
    if (ENFORCED.test(m18())) {
      const record = readPinRecord(REPOSITORY, readPin(REPOSITORY))
      // The judgment's corrections, the entries `OUTSIDE_MILESTONES` allows and those of a later
      // milestone reopen the window under the record with wave 3; the move empties it.
      const listed = Object.keys(window)
        .filter(
          (id) =>
            !window[id]?.every(
              (change) =>
                JUDGMENT.test(change.task) ||
                isAllowedOutside(id, change) ||
                LATER_MILESTONE.test(change.task),
            ),
        )
        .sort()
      if (listed.length > 0) {
        // The window's last commit X: the move to X is the next commit, data only.
        expect(listed).toEqual([...AMENDED_IN_T1, ...AMENDED_LATER].sort())
        expect(record.meta.suite.waves['3']).toBeUndefined()
      } else {
        const counts = (JSON.parse(read('conformance/spec-suite.json')) as SpecSuite).counts
        const sum = (key: 'each' | 'dynamic') =>
          WAVE_3.reduce((total, name) => total + (counts[name]?.[key] ?? 0), 0)
        expect(record.meta.suite.waves['3']).toEqual({ each: sum('each'), dynamic: sum('dynamic') })
      }
      expect(wave3Problems()).toEqual([])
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

    // A planted wave-3 set: a fourth Python package, a Rust tree without governance, a size
    // literal without models, a gate test with no wave-3 literal; the packages of waves 4 and 5 are
    // not wave 3.
    const planted: Wave3Tree = {
      ...REAL_TREE,
      packagesOf: (language) =>
        language === 'python'
          ? [...REAL_TREE.packagesOf(language), 'protocols', 'mcp', 'a2ui', 'fastapi']
          : REAL_TREE.packagesOf(language).filter((name) => name !== 'governance'),
      presentWave3: (language) => (language === 'python' ? [...WAVE_3] : ['context', 'models']),
      read: (path) =>
        path === 'scripts/test/size-rust.test.ts'
          ? 'const wave3 = { testing: 3800, context: 480, governance: 2300 }'
          : path === 'scripts/test/usage-languages.test.ts'
            ? 'const wave3 = []'
            : REAL_TREE.read(path),
    }
    expect(wave3Problems(planted)).toEqual([
      'python/: wave 3 holds context, governance, models, protocols',
      'rust/: wave 3 holds context, models',
      'presentWave3(rust) gives context, models',
      'scripts/test/size-rust.test.ts: the wave-3 literal holds context, governance',
      'scripts/test/usage-languages.test.ts: no wave-3 literal',
    ])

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
    // Planted entries of a later milestone: allowed under a maintainer's row, for any file, never
    // under an agent's row.
    const m19 = {
      task: 'M19 T1 (lugos-lpi.2.1)',
      date: '10 Dec',
      decision: 'Maintainer: M19 approved',
    }
    expect(
      windowProblems(
        {
          'scripts/test/parity.test.ts': [m19],
          'scripts/test/m18-evidence.test.ts': [m19],
        },
        decisions,
      ),
    ).toEqual([])
    expect(
      windowProblems(
        { 'scripts/test/parity.test.ts': [{ ...m19, decision: '(agent) M19 proposed' }] },
        decisions,
      ),
    ).toEqual([
      'scripts/test/parity.test.ts: cites "(agent) M19 proposed", not a maintainer\'s decisions row',
    ])
    // Planted judgment corrections: any pinned gate test under a "Maintainer: M18 judgment:" row,
    // never an agent's row nor another maintainer's row.
    const judgment = {
      task: 'M18 judgment corrections (lugos-gw4.14)',
      date: '7 Dec',
      decision: 'Maintainer: M18 judgment: Rust models tripwire 670',
    }
    expect(windowProblems({ 'scripts/test/parity-wave3.test.ts': [judgment] }, decisions)).toEqual(
      [],
    )
    expect(
      windowProblems(
        {
          'scripts/test/parity-wave3.test.ts': [{ ...judgment, decision: '(agent) M18 proposed' }],
          'scripts/test/size-rust.test.ts': [{ ...judgment, decision: 'Maintainer: M18 approved' }],
          'packages/core/src/a.ts': [judgment],
        },
        decisions,
      ),
    ).toEqual([
      'scripts/test/parity-wave3.test.ts: cites "(agent) M18 proposed", not a maintainer\'s decisions row',
      'scripts/test/size-rust.test.ts: a judgment correction under "Maintainer: M18 approved", not a "Maintainer: M18 judgment:" row',
      'packages/core/src/a.ts: a reference file, which M18 does not change',
    ])
    // The entries outside M18 the maintainer allowed (decisions, 7 Dec, "Maintainer: documents
    // may name other frameworks" and "Maintainer: a window entry outside M18"; 8 Dec, "Maintainer:
    // M18 landing: OUTSIDE_MILESTONES extended"): each file under its own row, nothing else.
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
    const landing = { ...named, decision: 'Maintainer: a window entry outside M18' }
    expect(
      windowProblems(
        {
          'scripts/test/m15-evidence.test.ts': [named],
          'scripts/test/m16-evidence.test.ts': [landing],
          'scripts/test/m18-evidence.test.ts': [landing],
        },
        decisions,
      ),
    ).toEqual([])
    expect(
      windowProblems(
        {
          'scripts/test/m15-evidence.test.ts': [landing],
          'scripts/test/m16-evidence.test.ts': [named],
        },
        decisions,
      ),
    ).toEqual([
      'scripts/test/m15-evidence.test.ts: not a pinned gate test ADR 0021 §2 names',
      'scripts/test/m15-evidence.test.ts: changed by lugos-gx9, not an M18 task',
      'scripts/test/m16-evidence.test.ts: not a pinned gate test ADR 0021 §2 names',
      'scripts/test/m16-evidence.test.ts: changed by lugos-gx9, not an M18 task',
    ])
  })

  it('FR-PRT20: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M18 in one of its languages, a test that exists and carries its ID, the commit it started from and its first failing assertion, and at exit every criterion has a row in each of its languages and the record has its "Checked in T11" section', () => {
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
      '| FR-PRT1 | gates | `scripts/test/parity-wave3.test.ts` | x | `38e69f6b` | y |',
      '| FR-PRT2 | gates | `scripts/test/no-such.test.ts` | x | `38e69f6b` | y |',
      '| FR-PRT3 | gates | `scripts/test/size-rust.test.ts` | x | `38e69f6b` | y |',
      '| FR-PRT7 | Python | `scripts/test/parity-wave3.test.ts` | x | `38e69f6b` | y |',
      '| FR-PRT99 | gates | `scripts/test/parity-wave3.test.ts` | x | `38e69f6b` | y |',
      '| FR-PRT4 | gates | `scripts/test/conformance/wave3.test.ts` | x | `HEAD` |  |',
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
    expect(problems.slice(6, 8)).toEqual([
      `${RECORD}:8: FR-PRT4 (gates): base \`HEAD\` is not a commit`,
      `${RECORD}:8: FR-PRT4 (gates): no first failing assertion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-PRT0 (gates)`)
    expect(problems).toContain(`${RECORD}: no "Checked in T11" section`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-PRT1 (gates)`)
  })
})
