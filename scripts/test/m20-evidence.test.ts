// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M20 (ADR 0025). FR-MED0: the pin window holds M20 entries only once M19 is done;
// each entry is an M20 task under the maintainer's row approving M20 (or, for T9 and T10, the row
// accepting M19; for T11, the row on M20's core size, the ag-ui usage test and T11, the only row
// T2's change to that ag-ui test may cite; T2's change to the wire-keys test cites the row letting
// it add `content` to the keys of `ToolResult`); nothing under `python/`, `rust/` or
// `conformance/corpus/` differs from M20's base `b4e3018d`, whose tracked files' SHA-256 the
// fixture `m20-base-b4e3018d.json` holds (captured with `git show`); `conformance/pin.json` still
// names `311895a3`. FR-MED22 (Beads `lugos-5qx`): the files M20 may change, file by file, and
// FR-GOV1 as the same row amends it (`api/core.d.ts` and the core's line count move only under
// that row). FR-MED21: the targets and tripwires of ADR 0025 §11 (Q2; core as amended on 10 Dec):
// passing a tripwire stops the task (ADR 0009). FR-MED19: each new export is used, not only
// excluded, by a usage test, and each new member is shown by one and named in its API snapshot
// (as FR-GOV30 of `m14-evidence.test.ts` checks M14's). FR-MED20: the red-evidence record
// `docs/context/usage/m20-red-evidence.md` names, for each criterion, a first test that exists and
// carries its ID, its base commit and its first failing assertion; at exit, every criterion has a
// row. This file is new after the pin `311895a3`.
// FR-MED0 narrowed in M21 T1 (ADR 0026 §7, FR-PMD1; decisions, 10 Dec, "Maintainer: M21
// approved"), with every freeze bounded: a later milestone's entry is accepted under a
// `Maintainer:` row; `python/` and `rust/` are held to M20's base only until the row "Maintainer:
// M21 approved" exists; the corpus keeps every file of M20's base unchanged, and a new release
// directory is accepted (ADR 0023 Q5); the window and pin rules apply only while the pin is
// `311895a3` or the window holds an M20 entry, so a later pin with an empty window passes.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { type Amendment, type CoreLines, coreAmendmentProblems } from '../lib/frozen.ts'
import { REPOSITORY, referenceFile } from '../lib/layout.ts'
import { waveStatuses } from '../lib/parity.ts'
import {
  checkReference,
  type PinWindow,
  readPin,
  readPinRecord,
  readWindow,
  WINDOW_FILE,
} from '../lib/pin.ts'
import { measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'
import { checkUsage, type EntryCoverage, type FileUses } from '../lib/usage.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))
const ENFORCED = /^(?:in exit|done)\b/i
const RECORD = 'docs/context/usage/m20-red-evidence.md'

/** The pin M20 starts from and keeps (NG2: no pin move in M20). */
const PIN = '311895a3'
/** M20's base: the SHA-256 of every file git tracks under `python/`, `rust/` and `conformance/corpus/`. */
const BASE = 'scripts/test/fixtures/m20-base-b4e3018d.json'
/** The rows that allow M20's window entries (decisions, 10 Dec). */
const APPROVED = 'Maintainer: M20 approved'
const ACCEPTED = 'Maintainer: M19 accepted'
const AMENDMENT = 'Maintainer: M20 core size, the ag-ui usage test and T11 (`lugos-5jr`)'
const WIRE_KEYS = 'Maintainer: M20 T2 may add `content` to the wire keys of `ToolResult` (FR-LANG4)'
const ROW_DATE = '10 Dec'
/** An M20 task, with its number. */
const TASK = /^M20 T(\d+)\b/
/** A later milestone's task, accepted under a `Maintainer:` row (FR-MED0 as narrowed in M21 T1). */
const LATER = /^M(?:2[1-9]|[3-9]\d|1\d\d)\b/
/** The row that ends the freeze of `python/` and `rust/` (decisions, 10 Dec). */
const M21_APPROVED = 'Maintainer: M21 approved'

/** FR-MED22: the packages whose `src/`, `test/` and API snapshot M20 may change. */
const PACKAGES = [
  'core',
  'provider-http',
  'otel',
  'context',
  'evals',
  'governance',
  'tools',
  'testing',
]
const REFERENCE = new RegExp(
  `^(?:packages/(?:${PACKAGES.join('|')})/(?:src|test)/|api/(?:${PACKAGES.join('|')})\\.d\\.ts$)`,
)
/** FR-MED22: the gate tests M20 may change, each with the tasks that may (`M20`: any of them). */
const GATES: Readonly<Record<string, string>> = {
  'scripts/test/m14-evidence.test.ts': 'M20',
  'scripts/test/framework-names.test.ts': 'M20 T9',
  'scripts/test/compatibility.test.ts': 'M20 T10',
  'scripts/test/compatibility-corpus.test.ts': 'M20 T10',
}
/** FR-MED22: files outside the list the maintainer let one task change, under one row only. */
const GRANTED: Readonly<Record<string, { readonly task: string; readonly decision: string }>> = {
  'packages/ag-ui/test/usage/decide-in-start-who-runs-what.test.ts': {
    task: 'M20 T2',
    decision: AMENDMENT,
  },
  'scripts/test/conformance/wire-keys.test.ts': { task: 'M20 T2', decision: WIRE_KEYS },
}
/** The rows an M20 task's window entry may cite, by task number (any other: `APPROVED` alone). */
const ROWS: Readonly<Record<string, readonly string[]>> = {
  '9': [APPROVED, ACCEPTED],
  '10': [APPROVED, ACCEPTED],
  '11': [APPROVED, AMENDMENT],
}

/** What the window rules read, so that a test can plant a case. */
type WindowTree = {
  /** M19's status line in `plan.md`. */
  readonly m19: string
  readonly decisions: string
  /** The M12 to M14 suites that hold `id`: each evidence test, and whether it has a row for `id`. */
  readonly suites: (id: string) => readonly { readonly evidence: string; readonly row: boolean }[]
}

/** The problems of a pin window under FR-MED0 and FR-MED22, each naming the file and the rule. */
function windowProblems(window: PinWindow, tree: WindowTree): string[] {
  const problems: string[] = []
  const entries = Object.entries(window)
  const opened = entries.some(([, changes]) => changes.some(({ task }) => TASK.test(task)))
  if (opened && !/^done\b/i.test(tree.m19)) {
    problems.push(`${WINDOW_FILE}: holds M20 entries while M19 is "${tree.m19}", not done`)
  }
  const lines = tree.decisions.split('\n')
  for (const [id, changes] of entries) {
    for (const { task, date, decision } of changes) {
      if (LATER.test(task)) {
        const row = lines.some((line) => line.startsWith(`| ${date} | **${decision}`))
        if (!decision.startsWith('Maintainer:') || !row) {
          problems.push(`${id}: ${task} cites "${decision}", not a maintainer's decisions row`)
        }
        continue
      }
      const number = TASK.exec(task)?.[1]
      if (number === undefined) {
        problems.push(`${id}: changed by ${task}, not an M20 task`)
        continue
      }
      const granted = GRANTED[id]
      const rows = granted === undefined ? (ROWS[number] ?? [APPROVED]) : [granted.decision]
      const row = lines.some((line) => line.startsWith(`| ${date} | **${decision}`))
      if (date !== ROW_DATE || !rows.includes(decision) || !row) {
        problems.push(
          `${id}: ${task} cites decisions, ${date}, "${decision}", not ${rows.map((title) => `"${title}"`).join(' or ')}`,
        )
      }
      const suites = tree.suites(id)
      const gate = GATES[id]
      if (granted !== undefined) {
        if (!new RegExp(`^${granted.task}\\b`).test(task)) {
          problems.push(
            `${id}: FR-MED22 lets ${granted.task} change it under "${granted.decision}", not ${task}`,
          )
        }
      } else if (gate !== undefined) {
        if (gate !== 'M20' && !new RegExp(`^${gate}\\b`).test(task)) {
          problems.push(`${id}: FR-MED22 lets ${gate} change it, not ${task}`)
        }
      } else if (!REFERENCE.test(id) && suites.length === 0) {
        problems.push(`${id}: outside the files FR-MED22 lets M20 change`)
      }
      for (const { evidence, row: amended } of suites) {
        if (!amended) {
          problems.push(
            `${id}: an M12 to M14 suite holds it, and ${evidence} has no AMENDED row for it`,
          )
        }
      }
    }
  }
  return problems
}

/** The release directory of a corpus path (`conformance/corpus/<release>/`). */
const releaseOf = (path: string) => /^conformance\/corpus\/[^/]+\//.exec(path)?.[0] ?? ''

/**
 * The problems of the current files against M20's base, each naming the file: under `python/` and
 * `rust/` only while `released` is false (the row "Maintainer: M21 approved" does not exist); in
 * the corpus, a file of the base changed or removed, or a new file in one of its release
 * directories (a new release directory is accepted).
 */
function baseProblems(
  base: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
  released: boolean,
): string[] {
  const problems: string[] = []
  const releases = new Set(
    Object.keys(base)
      .map(releaseOf)
      .filter((each) => each !== ''),
  )
  for (const path of [...new Set([...Object.keys(base), ...Object.keys(current)])].sort()) {
    const before = base[path]
    const now = current[path]
    if (before === now) continue
    const corpus = path.startsWith('conformance/corpus/')
    if (!corpus && released) continue
    if (corpus && before === undefined && !releases.has(releaseOf(path))) continue
    const what =
      before === undefined ? 'new since' : now === undefined ? 'removed since' : 'differs from'
    problems.push(`${path}: ${what} M20's base b4e3018d`)
  }
  return problems
}

/** Whether the window holds an entry of an M20 task. */
const holdsM20 = (window: PinWindow) =>
  Object.values(window).some((changes) => changes.some(({ task }) => TASK.test(task)))

/**
 * The problems of the pin under FR-MED0 as narrowed: a pin other than `311895a3` while the window
 * still holds an M20 entry (the move empties M20's window, ADR 0026 §7).
 */
function pinProblems(pin: string, window: PinWindow): string[] {
  if (pin === PIN || !holdsM20(window)) return []
  return [`conformance/pin.json: ${pin}, while ${WINDOW_FILE} still holds M20 entries`]
}

/**
 * What `.gitignore` keeps out of `python/` and `rust/`: the environments, caches and build output
 * the stages write there, by name anywhere or by path.
 */
const IGNORED_NAMES = new Set([
  '__pycache__',
  '.ruff_cache',
  'node_modules',
  'dist',
  'coverage',
  '.DS_Store',
])
const IGNORED_PATHS =
  /^(?:python\/\.venv(?:-3\.14)?|rust\/target|rust\/[^/]+\/sbom\.cdx\.json)$|\.tsbuildinfo$/

/** The SHA-256 of every file under `python/`, `rust/` and `conformance/corpus/` git would track. */
function currentFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(REPOSITORY, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`
      if (IGNORED_NAMES.has(entry.name) || IGNORED_PATHS.test(path)) continue
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        files[path] = createHash('sha256')
          .update(readFileSync(join(REPOSITORY, path)))
          .digest('hex')
      }
    }
  }
  for (const root of ['python', 'rust', 'conformance/corpus']) walk(root)
  return files
}

/**
 * ADR 0025 §11 (Q2): the M20 target and tripwire of each package it names; core's as amended on
 * 10 Dec (decisions, "Maintainer: M20 core size, the ag-ui usage test and T11"); testing's raised from 2,350
 * / 2,348 for the run-handle contract on 11 Dec (ADR 0028 §4; decisions, 11 Dec, "Maintainer:
 * lugos-9tm.16 testing size (ADR 0028 §4)"); both raised for M24, each tripwire equal to its target
 * (decisions, 12 Dec, "Maintainer: M24 sizes of testing and core"). Until the first core file of M24
 * T4, `SIZE_TARGETS` keeps core's lower target of 10 Dec, which FR-LANG0 compares with the pin.
 */
const M20_SIZES: Readonly<Record<string, { readonly target: number; readonly tripwire: number }>> =
  {
    core: { target: 2650, tripwire: 2650 },
    'provider-http': { target: 1750, tripwire: 1720 },
    otel: { target: 700, tripwire: 685 },
    testing: { target: 3200, tripwire: 3200 },
  }

const CORE_TARGET_OF_M20 = 2420

/** A package as measured, with the target `SIZE_TARGETS` gives it. */
type Measured = {
  readonly directory: string
  readonly lines: number
  readonly target: number | null
}

/** The problems of the measured sizes under FR-MED21, against the pin record's targets. */
function sizeProblems(
  sizes: readonly Measured[],
  recorded: Readonly<Record<string, readonly [number, number | null]>>,
): string[] {
  const problems: string[] = []
  for (const { directory, lines, target } of sizes) {
    const where = `packages/${directory}`
    const pinned = recorded[directory]?.[1] ?? null
    const m20 = M20_SIZES[directory]
    if (m20 !== undefined) {
      const former = directory === 'core' ? CORE_TARGET_OF_M20 : pinned
      if (target !== pinned && target !== m20.target && target !== former) {
        problems.push(
          `${where}: target ${target}, neither the pin record’s ${pinned} nor the ${m20.target} of ADR 0025 §11`,
        )
      }
      if (lines > m20.tripwire) {
        problems.push(
          `${where}: ${lines} non-test lines, above its M20 tripwire of ${m20.tripwire} (ADR 0009: the task stops and reports)`,
        )
      }
      continue
    }
    // A package added after the pin has no recorded target; its own milestone sets one.
    if (recorded[directory] !== undefined && target !== pinned) {
      problems.push(
        `${where}: target ${target}, not the pin record’s ${pinned}, which ADR 0025 §11 keeps`,
      )
    }
    if (target !== null && lines > target) {
      problems.push(`${where}: ${lines} non-test lines, above its target of ${target}`)
    }
  }
  return problems
}

/** FR-MED19: the new exports, each by its entry point, that a usage test must use (not exclude). */
const NEW_EXPORTS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  '@lugos/core': {
    '.': [
      'ContentPart',
      'FilePart',
      'ImagePart',
      'MEDIA_TOKENS',
      'RunInput',
      'isToolContent',
      'requestByteLength',
      'toolContent',
    ],
  },
}

/**
 * FR-MED19: the new members, which are no export of their own: each is shown by a usage test that
 * imports `uses` and whose text matches `shown`, and is named in the API snapshot `api`.
 */
const NEW_MEMBERS: readonly {
  readonly what: string
  readonly uses: string
  readonly shown: RegExp
  readonly api: string
  readonly named: string
}[] = [
  {
    what: 'the content kind',
    uses: '@lugos/core toolContent',
    shown: /kind: 'content'/,
    api: 'api/core.d.ts',
    named: "readonly kind: 'value' | 'error' | 'denied' | 'content';",
  },
  {
    what: 'the attached outcome',
    uses: '@lugos/core toolContent',
    shown: /type: 'attached'/,
    api: 'api/core.d.ts',
    named: "readonly type: 'attached';",
  },
  {
    what: 'mapping_unsupported',
    uses: '@lugos/provider-http httpProvider',
    shown: /code: 'mapping_unsupported'/,
    api: 'api/provider-http.d.ts',
    named: "'mapping_unsupported'",
  },
  {
    what: 'budget.mediaTokens',
    uses: '@lugos/core defineAgent',
    shown: /budget: \{[^}]*\bmediaTokens\b/,
    api: 'api/core.d.ts',
    named: 'readonly mediaTokens?: number;',
  },
  {
    what: "compaction's mediaTokens",
    uses: '@lugos/context compaction',
    shown: /compaction\(\{[\s\S]*?\n\s*mediaTokens[,:]/,
    api: 'api/context.d.ts',
    named: 'readonly mediaTokens?: number;',
  },
  {
    what: "requestByteLength's options",
    uses: '@lugos/core requestByteLength',
    shown: /requestByteLength\([^)]*\{ mediaTokens\b/,
    api: 'api/core.d.ts',
    named: 'options: {\n    readonly mediaTokens?: number;\n}): number;',
  },
  {
    what: "requestByteLength's documentation",
    uses: '@lugos/core requestByteLength',
    shown: /requestByteLength\(/,
    api: 'api/core.d.ts',
    named: 'The input-token bound of a model call, counting bytes and media parts',
  },
]

/**
 * The problems of the usage tests under FR-MED19: a new export not used by a usage test (an
 * exclusion does not count), a new member no usage test shows, or one its API snapshot lacks.
 */
function usageProblems(
  coverage: readonly EntryCoverage[],
  files: readonly FileUses[],
  readFile: (path: string) => string,
): string[] {
  const problems: string[] = []
  for (const [name, entries] of Object.entries(NEW_EXPORTS)) {
    for (const [entry, exports] of Object.entries(entries)) {
      const row = coverage.find((each) => each.package === name && each.entry === entry)
      for (const exported of exports) {
        if (!row?.used.includes(exported)) {
          problems.push(`${name} ${entry}: ${exported} is used by no usage test`)
        }
      }
    }
  }
  for (const { what, uses, shown, api, named } of NEW_MEMBERS) {
    const users = files.filter((file) => file.uses.includes(uses))
    if (!users.some((file) => shown.test(readFile(file.file)))) {
      problems.push(`${what}: no usage test importing ${uses} shows it (${shown})`)
    }
    if (!readFile(api).includes(named)) problems.push(`${what}: ${api} does not name it`)
  }
  return problems
}

/** A row of the record: its criterion, first test, base and first failing assertion. */
type RecordRow = {
  line: number
  criterion: string
  test: string
  base: string
  assertion: string
}

/** The rows of every table of the record whose header starts `| Criterion | First test |`. */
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
    if (header[0] !== 'Criterion' || header[1] !== 'First test') continue
    const cell = (name: string) => cells[header?.indexOf(name) ?? -1] ?? ''
    rows.push({
      line: index + 1,
      criterion: /^FR-MED\d+/.exec(cells[0] ?? '')?.[0] ?? cells[0] ?? '',
      test: /`([^`]+)`/.exec(cell('First test'))?.[1] ?? '',
      base: cell('Base'),
      assertion: cell('First failing assertion').trim(),
    })
  }
  return rows
}

/**
 * The problems of the record's rows: a criterion outside M20, a test that does not exist or does
 * not carry the criterion's ID, a base that is not a commit, no first failing assertion; with
 * `complete`, also each criterion of `ids` without a row.
 */
function recordProblems(
  markdown: string,
  ids: readonly string[],
  readTest: (path: string) => string | null,
  complete: boolean,
): string[] {
  const problems: string[] = []
  const rows = recordRows(markdown)
  for (const { line, criterion, test, base, assertion } of rows) {
    const where = `${RECORD}:${line}: ${criterion}`
    if (!ids.includes(criterion)) problems.push(`${where}: not a criterion of M20`)
    const text = readTest(test)
    if (text === null) problems.push(`${where}: ${test || '(no test)'} does not exist`)
    else if (!text.includes(`${criterion}:`)) problems.push(`${where}: ${test} lacks ${criterion}`)
    if (!/^`[0-9a-f]{7,40}`$/.test(base)) {
      problems.push(`${where}: base ${base || '(none)'} is not a commit`)
    }
    if (assertion === '') problems.push(`${where}: no first failing assertion`)
  }
  if (complete) {
    for (const id of ids) {
      if (!rows.some((row) => row.criterion === id)) problems.push(`${RECORD}: no row for ${id}`)
    }
  }
  return problems
}

const decisions = read('docs/context/decisions.md')
const plan = read('docs/context/plan.md')
const m20 = parseMilestones(plan, 20).find((milestone) => milestone.name === 'M20')

/** The M12 to M14 suites, each with its evidence test and the paths its fixture holds. */
const SUITES = [
  ['scripts/test/m12-evidence.test.ts', 'm12-suite-5769429'],
  ['scripts/test/m13-evidence.test.ts', 'm13-suite-5fedb32'],
  ['scripts/test/m14-evidence.test.ts', 'm14-suite-badfabc'],
].map(([evidence = '', suite = '']) => ({
  evidence,
  held: new Set(
    Object.keys(
      (JSON.parse(read(`scripts/test/fixtures/${suite}.json`)) as { files: object }).files,
    ),
  ),
  rows: amendmentRows(read(evidence)),
}))

/** The paths of the `AMENDED` and `ADDED_ONLY` tables of an evidence test's source. */
function amendmentRows(source: string): Set<string> {
  const rows = new Set<string>()
  for (const table of source.matchAll(/const (?:AMENDED|ADDED_ONLY)[^=]*= \{\n([\s\S]*?)\n\}/g)) {
    for (const row of (table[1] ?? '').matchAll(/^\s*'([^']+)':/gm)) rows.add(row[1] ?? '')
  }
  return rows
}

const REAL: WindowTree = {
  m19: waveStatuses(plan).m19 ?? '',
  decisions,
  suites: (id) =>
    SUITES.filter((suite) => suite.held.has(id)).map((suite) => ({
      evidence: suite.evidence,
      row: suite.rows.has(id),
    })),
}

const readTest = (path: string) => {
  if (path === '') return null
  const file = referenceFile(REPOSITORY, path)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

describe('M20 evidence', () => {
  it('FR-MED0: given the tree at each M20 commit, plan.md and conformance/unpinned.json, when m20-evidence runs, then M19 is done before the first M20 entry exists, the window holds only M20 tasks under the maintainer’s row approving M20 (or, for T9 and T10, the row accepting M19; for T11, the row on M20’s core size, the ag-ui usage test and T11), each file within FR-MED22’s list, and a later milestone’s entries under a Maintainer: row; nothing under python/ or rust/ differs from M20’s base until the row "Maintainer: M21 approved" exists, no file of M20’s base under conformance/corpus/ differs (a new release directory passes), and conformance/pin.json stays 311895a3 while the window holds an M20 entry (narrowed in M21 T1, ADR 0026 §7)', async () => {
    const pin = readPin(REPOSITORY)
    const window = readWindow(REPOSITORY)
    expect(pinProblems(pin, window)).toEqual([])
    expect(await checkReference(REPOSITORY)).toEqual([])
    if (pin === PIN || holdsM20(window)) expect(windowProblems(window, REAL)).toEqual([])
    const base = JSON.parse(read(BASE)) as { commit: string; files: Record<string, string> }
    expect(base.commit).toBe('b4e3018d')
    expect(Object.keys(base.files).length).toBeGreaterThan(1000)
    const released = decisions
      .split('\n')
      .some((line) => line.startsWith(`| 10 Dec | **${M21_APPROVED}.**`))
    expect(baseProblems(base.files, currentFiles(), released)).toEqual([])

    // Planted: an M20 entry while M19 is in exit; T9 and T10 under the row accepting M19; an M19
    // task, and an M20 task citing the row accepting M19, which only T9 and T10 may cite.
    const t2 = { task: 'M20 T2', date: ROW_DATE, decision: APPROVED }
    expect(
      windowProblems({ 'packages/core/src/x.ts': [t2] }, { ...REAL, m19: 'in exit (10 Dec)' }),
    ).toEqual([`${WINDOW_FILE}: holds M20 entries while M19 is "in exit (10 Dec)", not done`])
    expect(
      windowProblems(
        {
          'scripts/test/framework-names.test.ts': [{ ...t2, task: 'M20 T9', decision: ACCEPTED }],
          'scripts/test/compatibility.test.ts': [{ ...t2, task: 'M20 T10 (lugos-b1o)' }],
          'scripts/test/compatibility-corpus.test.ts': [
            { ...t2, task: 'M20 T10', decision: ACCEPTED },
          ],
        },
        REAL,
      ),
    ).toEqual([])
    expect(
      windowProblems(
        {
          'packages/core/src/x.ts': [
            { ...t2, task: 'M19 T3' },
            { ...t2, decision: ACCEPTED },
          ],
        },
        REAL,
      ),
    ).toEqual([
      'packages/core/src/x.ts: changed by M19 T3, not an M20 task',
      `packages/core/src/x.ts: M20 T2 cites decisions, 10 Dec, "${ACCEPTED}", not "${APPROVED}"`,
    ])

    // Planted: a changed Python file, a removed Rust file, a new corpus file.
    const [python, rust] = ['python/core/pyproject.toml', 'rust/Cargo.toml']
    const current: Record<string, string> = { ...base.files, [python]: '0' }
    delete current[rust]
    current['conformance/corpus/typescript-0.9.0/new.json'] = '1'
    expect(baseProblems(base.files, current, false)).toEqual([
      "conformance/corpus/typescript-0.9.0/new.json: new since M20's base b4e3018d",
      "python/core/pyproject.toml: differs from M20's base b4e3018d",
      "rust/Cargo.toml: removed since M20's base b4e3018d",
    ])
  })

  it('FR-PMD1: given planted trees (a python/ file changed with and without the row "Maintainer: M21 approved", an M21 T1 entry under an agent’s row, a corpus file of M20’s base changed, a new corpus directory python-0.2.0/ holding a run record, the pin moved with an M20 entry still listed and with an empty window), when FR-MED0 as narrowed in M21 T1 reads them, then the first passes and the second fails naming the file, the agent’s row fails, the changed corpus file fails, the new corpus directory passes, and the moved pin fails while an M20 entry is listed and passes with the window empty', () => {
    const base = JSON.parse(read(BASE)) as { commit: string; files: Record<string, string> }
    const t2 = { task: 'M20 T2', date: ROW_DATE, decision: APPROVED }
    // Planted (FR-PMD1): an M21 T1 entry under the maintainer's row passes, under an agent's row
    // fails; so does an M22 entry.
    const m21 = { task: 'M21 T1 (lugos-8op.2)', date: ROW_DATE, decision: M21_APPROVED }
    const agent = '(agent) M21 T1 (`lugos-8op.2`)'
    expect(
      windowProblems(
        {
          'scripts/test/size-rust.test.ts': [m21],
          'packages/ag-ui/src/x.ts': [{ ...m21, task: 'M22 T1' }],
        },
        REAL,
      ),
    ).toEqual([])
    expect(
      windowProblems({ 'scripts/test/size-rust.test.ts': [{ ...m21, decision: agent }] }, REAL),
    ).toEqual([
      `scripts/test/size-rust.test.ts: M21 T1 (lugos-8op.2) cites "${agent}", not a maintainer's decisions row`,
    ])

    // Planted: a changed Python file, a removed Rust file, a new corpus file in a release
    // directory of the base, a changed corpus file; a new release directory with a run record.
    const [python, rust] = ['python/core/pyproject.toml', 'rust/Cargo.toml']
    const record = 'conformance/corpus/python-0.1.0/runs/approval-approved/record.json'
    expect(base.files[record]).toBeDefined()
    const current: Record<string, string> = { ...base.files, [python]: '0', [record]: '2' }
    delete current[rust]
    current['conformance/corpus/typescript-0.9.0/new.json'] = '1'
    current['conformance/corpus/python-0.2.0/release.json'] = '3'
    current['conformance/corpus/python-0.2.0/runs/approval-approved/record.json'] = '4'
    expect(baseProblems(base.files, current, false)).toEqual([
      `${record}: differs from M20's base b4e3018d`,
      "conformance/corpus/typescript-0.9.0/new.json: new since M20's base b4e3018d",
      "python/core/pyproject.toml: differs from M20's base b4e3018d",
      "rust/Cargo.toml: removed since M20's base b4e3018d",
    ])
    // With the row "Maintainer: M21 approved", python/ and rust/ are free; the corpus is not.
    expect(baseProblems(base.files, current, true)).toEqual([
      `${record}: differs from M20's base b4e3018d`,
      "conformance/corpus/typescript-0.9.0/new.json: new since M20's base b4e3018d",
    ])

    // Planted pins: a later pin while an M20 entry is listed fails; with M20's window emptied (a
    // later milestone's entry left) it passes, and so does 311895a3 with M20's entries.
    expect(pinProblems('abcdef12', { 'packages/core/src/x.ts': [t2] })).toEqual([
      `conformance/pin.json: abcdef12, while ${WINDOW_FILE} still holds M20 entries`,
    ])
    expect(pinProblems('abcdef12', {})).toEqual([])
    expect(
      pinProblems('abcdef12', { 'scripts/test/x.test.ts': [{ ...m21, task: 'M22 T1' }] }),
    ).toEqual([])
    expect(pinProblems(PIN, { 'packages/core/src/x.ts': [t2] })).toEqual([])
  })

  it('FR-MED22: given the maintainer’s row "Maintainer: M20 approved", a planted window entry for packages/core/src/x.ts citing M20 T2, one citing another row, a changed api/core.d.ts with and without a CORE_AMENDED row, and a changed suite-held test without an AMENDED row, when FR-LANG0, FR-FU0 and FR-GOV1 run, then the window lists only the files FR-MED22 allows, the first plant passes, the others fail naming file and rule, and FR-GOV1 accepts api/core.d.ts and CORE_LINES only as amended under that row', () => {
    // The row exists, titled as `LATER` (m19-evidence) and `LATER_MILESTONE` (m18-evidence) need.
    expect(
      decisions.split('\n').some((line) => line.startsWith(`| 10 Dec | **${APPROVED}.**`)),
    ).toBe(true)
    const t2 = { task: 'M20 T2', date: ROW_DATE, decision: APPROVED }
    expect(windowProblems({ 'packages/core/src/x.ts': [t2] }, REAL)).toEqual([])
    const agent = '(agent) M20 T1 (`lugos-8b2.1`)'
    expect(
      windowProblems({ 'packages/core/src/x.ts': [{ ...t2, decision: agent }] }, REAL),
    ).toEqual([
      `packages/core/src/x.ts: M20 T2 cites decisions, 10 Dec, "${agent}", not "${APPROVED}"`,
    ])

    // The list, file by file: each allowed kind passes; a package, a snapshot or a gate test
    // outside it fails, and so does a named gate test changed by a task the list does not name.
    expect(
      windowProblems(
        {
          'packages/provider-http/test/acceptance/media/chat.test.ts': [{ ...t2, task: 'M20 T3' }],
          'packages/testing/src/store-contracts.ts': [{ ...t2, task: 'M20 T4' }],
          'api/core.d.ts': [t2],
          'api/governance.d.ts': [{ ...t2, task: 'M20 T4' }],
          'scripts/test/m14-evidence.test.ts': [{ ...t2, task: 'M20 T1 (lugos-8b2.1)' }],
          'scripts/test/size.test.ts': [t2],
        },
        REAL,
      ),
    ).toEqual([])
    expect(
      windowProblems(
        {
          'packages/ag-ui/src/domain/mapping.ts': [t2],
          'packages/core/README.md': [t2],
          'api/a2ui.d.ts': [t2],
          'scripts/test/pin-window.test.ts': [t2],
          'scripts/test/framework-names.test.ts': [t2],
          'scripts/test/compatibility.test.ts': [{ ...t2, task: 'M20 T9' }],
        },
        REAL,
      ),
    ).toEqual([
      'packages/ag-ui/src/domain/mapping.ts: outside the files FR-MED22 lets M20 change',
      'packages/core/README.md: outside the files FR-MED22 lets M20 change',
      'api/a2ui.d.ts: outside the files FR-MED22 lets M20 change',
      'scripts/test/pin-window.test.ts: outside the files FR-MED22 lets M20 change',
      'scripts/test/framework-names.test.ts: FR-MED22 lets M20 T9 change it, not M20 T2',
      'scripts/test/compatibility.test.ts: FR-MED22 lets M20 T10 change it, not M20 T9',
    ])

    // The row "Maintainer: M20 core size, the ag-ui usage test and T11" (10 Dec): the ag-ui usage
    // test only as T2's under that row, with its AMENDED rows (planted here); T11 under that row
    // or the row approving M20, not under another; any other task's entry not under that row.
    expect(
      decisions.split('\n').some((line) => line.startsWith(`| 10 Dec | **${AMENDMENT}.**`)),
    ).toBe(true)
    const agUi = 'packages/ag-ui/test/usage/decide-in-start-who-runs-what.test.ts'
    const rowed: WindowTree = {
      ...REAL,
      suites: (id) => REAL.suites(id).map((suite) => ({ ...suite, row: true })),
    }
    expect(REAL.suites(agUi).length).toBe(3)
    const amended = { ...t2, decision: AMENDMENT }
    expect(
      windowProblems(
        {
          [agUi]: [{ ...amended, task: 'M20 T2 (lugos-8b2.2)' }],
          'packages/provider-http/src/transport/x.ts': [{ ...amended, task: 'M20 T11' }],
          'packages/provider-http/test/acceptance/x.test.ts': [
            { ...t2, task: 'M20 T11 (lugos-5jr)' },
          ],
          'api/provider-http.d.ts': [{ ...amended, task: 'M20 T11 (lugos-5jr)' }],
        },
        rowed,
      ),
    ).toEqual([])
    expect(
      windowProblems(
        {
          [agUi]: [{ ...amended, task: 'M20 T3' }, t2],
          'packages/provider-http/src/transport/x.ts': [
            { ...amended, task: 'M20 T11', decision: ACCEPTED },
          ],
          'packages/core/src/x.ts': [amended],
          'packages/otel/src/x.ts': [{ ...amended, task: 'M20 T4' }],
        },
        rowed,
      ),
    ).toEqual([
      `${agUi}: FR-MED22 lets M20 T2 change it under "${AMENDMENT}", not M20 T3`,
      `${agUi}: M20 T2 cites decisions, 10 Dec, "${APPROVED}", not "${AMENDMENT}"`,
      `packages/provider-http/src/transport/x.ts: M20 T11 cites decisions, 10 Dec, "${ACCEPTED}", not "${APPROVED}" or "${AMENDMENT}"`,
      `packages/core/src/x.ts: M20 T2 cites decisions, 10 Dec, "${AMENDMENT}", not "${APPROVED}"`,
      `packages/otel/src/x.ts: M20 T4 cites decisions, 10 Dec, "${AMENDMENT}", not "${APPROVED}"`,
    ])

    // The row "Maintainer: M20 T2 may add `content` to the wire keys of `ToolResult` (FR-LANG4)"
    // (10 Dec): the wire-keys gate test only as T2's under that row.
    expect(
      decisions.split('\n').some((line) => line.startsWith(`| 10 Dec | **${WIRE_KEYS}.**`)),
    ).toBe(true)
    const wireKeys = 'scripts/test/conformance/wire-keys.test.ts'
    const keyed = { task: 'M20 T2 (lugos-8b2.2)', date: ROW_DATE, decision: WIRE_KEYS }
    expect(windowProblems({ [wireKeys]: [keyed] }, REAL)).toEqual([])
    expect(windowProblems({ [wireKeys]: [t2, { ...keyed, task: 'M20 T3' }] }, REAL)).toEqual([
      `${wireKeys}: M20 T2 cites decisions, 10 Dec, "${APPROVED}", not "${WIRE_KEYS}"`,
      `${wireKeys}: FR-MED22 lets M20 T2 change it under "${WIRE_KEYS}", not M20 T3`,
    ])

    // A changed suite-held test without an AMENDED row: a package test and a gate test, each
    // held by the three suites, with no row in any of their evidence tests.
    expect(
      windowProblems(
        {
          'packages/core/test/acceptance/budgets.test.ts': [t2],
          'scripts/test/criteria.test.ts': [t2],
        },
        REAL,
      ),
    ).toEqual([
      ...['m12', 'm13', 'm14'].map(
        (m) =>
          `packages/core/test/acceptance/budgets.test.ts: an M12 to M14 suite holds it, and scripts/test/${m}-evidence.test.ts has no AMENDED row for it`,
      ),
      ...['m12', 'm13', 'm14'].map(
        (m) =>
          `scripts/test/criteria.test.ts: an M12 to M14 suite holds it, and scripts/test/${m}-evidence.test.ts has no AMENDED row for it`,
      ),
    ])

    // FR-GOV1: a changed api/core.d.ts and a moved CORE_LINES pass under the row, not otherwise.
    const cited = `M20 T2, FR-MED1 (decisions, 10 Dec, "${APPROVED}")`
    const listed: Record<string, Amendment> = {
      'api/core.d.ts': { sha256: '0', decision: cited },
    }
    const moved: CoreLines = { lines: 2340, decision: cited }
    expect(coreAmendmentProblems(listed, moved, 2229, APPROVED)).toEqual([])
    expect(coreAmendmentProblems({}, { lines: 2229, decision: 'M16' }, 2229, APPROVED)).toEqual([])
    const other = 'M16 T1 (decisions, 7 Dec, "M16 evidence amendments")'
    expect(
      coreAmendmentProblems(
        { 'api/core.d.ts': { sha256: '0', decision: other } },
        { lines: 2340, decision: other },
        2229,
        APPROVED,
      ),
    ).toEqual([
      `api/core.d.ts: amended under "${other}", not under decisions "${APPROVED}"`,
      `CORE_LINES: 2340, moved from 2229 under "${other}", not under decisions "${APPROVED}"`,
    ])
  })

  it('FR-MED21: given the tree at each M20 commit, when the size report measures it, then core stays within 2,650, provider-http 1,720, otel 685 and testing 3,200 (the M20 tripwires of ADR 0025 §11, core and testing as amended on 12 Dec for M24), every other package within its target, and each target is the pin record’s or the one ADR 0025 §11 approves', async () => {
    expect(M20_SIZES).toEqual({
      core: { target: 2650, tripwire: 2650 },
      'provider-http': { target: 1750, tripwire: 1720 },
      otel: { target: 700, tripwire: 685 },
      testing: { target: 3200, tripwire: 3200 },
    })
    const recorded = readPinRecord(REPOSITORY, PIN).meta.sizes
    const sizes = await measureWorkspace(REPOSITORY, SIZE_TARGETS)
    expect(sizeProblems(sizes, recorded)).toEqual([])

    // Planted: core past its tripwire, otel's target neither the record's nor ADR 0025's, a
    // target ADR 0025 does not change raised, a package above its target.
    const planted: Measured[] = [
      { directory: 'core', lines: 2651, target: 2650 },
      { directory: 'provider-http', lines: 1700, target: 1750 },
      { directory: 'otel', lines: 650, target: 690 },
      { directory: 'testing', lines: 2348, target: 2350 },
      { directory: 'tools', lines: 500, target: 650 },
      { directory: 'evals', lines: 1501, target: 1500 },
    ]
    expect(sizeProblems(planted, recorded)).toEqual([
      'packages/core: 2651 non-test lines, above its M20 tripwire of 2650 (ADR 0009: the task stops and reports)',
      'packages/otel: target 690, neither the pin record’s 650 nor the 700 of ADR 0025 §11',
      'packages/tools: target 650, not the pin record’s 600, which ADR 0025 §11 keeps',
      'packages/evals: 1501 non-test lines, above its target of 1500',
    ])
  })

  it('FR-MED19: given the new exports ImagePart, FilePart, ContentPart, RunInput, toolContent, isToolContent, MEDIA_TOKENS and requestByteLength, and the new members (the content kind, the attached outcome, mapping_unsupported, budget.mediaTokens, compaction’s mediaTokens, requestByteLength’s options), when check-usage and the API snapshots are read, then each is used by a usage test and named in its snapshot', () => {
    const { coverage, files } = checkUsage(REPOSITORY)
    const readFile = (path: string) => readFileSync(referenceFile(REPOSITORY, path), 'utf8')
    expect(usageProblems(coverage, files, readFile)).toEqual([])

    // Planted: an export only excluded, a member no usage test shows, a snapshot that lacks one.
    const excluded = coverage.map((row) =>
      row.package === '@lugos/core' && row.entry === '.'
        ? {
            ...row,
            used: row.used.filter((name) => name !== 'MEDIA_TOKENS'),
            excluded: [...row.excluded, { name: 'MEDIA_TOKENS', reason: 'planted' }],
          }
        : row,
    )
    const planted = (path: string) =>
      readFile(path)
        .replaceAll("type: 'attached'", "type: 'returned'")
        .replaceAll("'mapping_unsupported'", "'provider_error'")
    expect(usageProblems(excluded, files, planted)).toEqual([
      '@lugos/core .: MEDIA_TOKENS is used by no usage test',
      `the attached outcome: no usage test importing @lugos/core toolContent shows it (/type: 'attached'/)`,
      'the attached outcome: api/core.d.ts does not name it',
      `mapping_unsupported: no usage test importing @lugos/provider-http httpProvider shows it (/code: 'mapping_unsupported'/)`,
      'mapping_unsupported: api/provider-http.d.ts does not name it',
    ])
  })

  it('FR-MED20: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M20, a test that exists and carries its ID, the commit it started from and its first failing assertion, and at exit every criterion has a row', () => {
    expect(exists(RECORD)).toBe(true)
    const ids = m20?.ids ?? []
    expect(ids).toContain('FR-MED22')
    const record = read(RECORD)
    expect(recordRows(record).length).toBeGreaterThan(0)
    expect(recordProblems(record, ids, readTest, ENFORCED.test(m20?.status ?? ''))).toEqual([])

    const planted = [
      '| Criterion | First test | What was missing | Base | First failing assertion |',
      '|---|---|---|---|---|',
      '| FR-MED0 | `scripts/test/m20-evidence.test.ts` | x | `b4e3018d` | y |',
      '| FR-MED1 | `packages/core/test/acceptance/no-such.test.ts` | x | `b4e3018d` | y |',
      '| FR-MED2 | `scripts/test/m19-evidence.test.ts` | x | `b4e3018d` | y |',
      '| FR-MED99 | `scripts/test/m19-evidence.test.ts` | x | `b4e3018d` | y |',
      '| FR-MED22 | `scripts/test/m20-evidence.test.ts` | x | `HEAD` |  |',
      '',
      'A paragraph ends the table; a row after it without a header is not read.',
      '',
      '| FR-MED3 | `no/such.test.ts` | x | `b4e3018d` | y |',
      '',
    ].join('\n')
    const problems = recordProblems(planted, ids, readTest, true)
    expect(problems.slice(0, 6)).toEqual([
      `${RECORD}:4: FR-MED1: packages/core/test/acceptance/no-such.test.ts does not exist`,
      `${RECORD}:5: FR-MED2: scripts/test/m19-evidence.test.ts lacks FR-MED2`,
      `${RECORD}:6: FR-MED99: not a criterion of M20`,
      `${RECORD}:6: FR-MED99: scripts/test/m19-evidence.test.ts lacks FR-MED99`,
      `${RECORD}:7: FR-MED22: base \`HEAD\` is not a commit`,
      `${RECORD}:7: FR-MED22: no first failing assertion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-MED3`)
    expect(problems).toContain(`${RECORD}: no row for FR-MED21`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-MED0`)
    expect(recordProblems(planted, ids, readTest, false)).toEqual(problems.slice(0, 6))
  })
})
