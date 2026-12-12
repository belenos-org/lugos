// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M22 (ADR 0027). FR-RPP0: while the pin is M21's `010221ab`, the pin window holds
// M22 entries only, each an `M22 T…` task under the maintainer's row "Maintainer: M22 approved" on
// one of the eleven files that row allows (the ten pinned gate tests of ADR 0027 §7 and the
// governed-run example of T1b, `lugos-1kj`). While M22 is not done, every file git tracked under
// `typescript/` and `python/` at M22's base `33a1867b` is unchanged (a `pyproject.toml` read with
// its pin written `<pin>`, so that the data-only pin move keeps it equal; the example T1b fixes, once
// the window lists it), and `rust/Cargo.lock` holds the base's 98 registry packages (name, version,
// checksum) and no other, its only new entries the members `lugos-mcp` and `lugos-a2a`; the fixture
// `m22-base-33a1867b.json` holds those hashes and packages, captured with `git show`. Once M22 is in
// exit, Rust's wave 4 is exactly `mcp` and `a2a` in `parity.ts` and every amended gate test, and the
// Rust map keeps an `out-of-scope` row for `a2ui` only (with `ag-ui` and `elysia` until M23); once the pin has moved,
// the window holds no M22 entry (a later milestone's under a `Maintainer:` row is accepted, and so
// is an entry `OUTSIDE_MILESTONES` allows, before or after the move), and
// every port manifest declares the pin; once M22 is done the pin has moved. FR-RPP3: the
// dependency rules of the two crates, planted. FR-RPP15: `rust/README.md` and the MCP and A2A
// guides say what the Rust protocol clients are (the crate READMEs are read by their own tests).
// FR-RPP16: the red-evidence record
// `docs/context/usage/m22-red-evidence.md`, one row per criterion and language, complete at exit.
// This file is new after the pin `010221ab`.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cargoReferenceProblems, pyprojectReferenceProblems } from '../lib/compatibility.ts'
import { parseMilestones } from '../lib/criteria.ts'
import { countedTitles, parseImplementations } from '../lib/criteria-languages.ts'
import { parseRustGraph, scanRust } from '../lib/deps-rust.ts'
import { REPOSITORY } from '../lib/layout.ts'
import { checkRustLicences } from '../lib/licences-rust.ts'
import { presentRustWave4, RUST_WAVE_4 } from '../lib/parity.ts'
import {
  checkReference,
  isAllowedOutside,
  OUTSIDE_MILESTONES,
  type PinWindow,
  readPin,
  readPinRecord,
  readWindow,
  WINDOW_FILE,
} from '../lib/pin.ts'
import { type CrateCoverage, checkRustUsage } from '../lib/usage-rust.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const IN_EXIT = /^(?:in exit|done)\b/i
const DONE = /^done\b/i
const RECORD = 'docs/context/usage/m22-red-evidence.md'
const plan = read('docs/context/plan.md')
const decisions = read('docs/context/decisions.md')
const m22 = () => parseMilestones(plan, 22).find((milestone) => milestone.name === 'M22')

/** The pin M21 left, which M22 keeps until its data-only move (ADR 0027 §7). */
const M21_PIN = '010221ab'
/** M22's base: the hashes of the files under `typescript/` and `python/`, and the lock's packages. */
const BASE = 'scripts/test/fixtures/m22-base-33a1867b.json'
type Base = {
  readonly commit: string
  readonly files: Readonly<Record<string, string>>
  readonly members: readonly string[]
  readonly registry: readonly string[]
}
const base = JSON.parse(read(BASE)) as Base
const APPROVED = 'Maintainer: M22 approved'
const ROW_DATE = '11 Dec'
const M22_TASK = /^M22 T\d+[a-z]?\b/
const LATER = /^M(?:2[3-9]|[3-9]\d|1\d\d)\b/
/** The members M22 adds to `rust/Cargo.lock` (ADR 0027 §10). */
const NEW_MEMBERS = ['lugos-a2a', 'lugos-mcp']

/**
 * ADR 0027 §7 and the maintainer's row of 11 Dec: the covered files M22 may change through the
 * window, each with the row its entries cite. A later maintainer's row that names a file adds it
 * here with that row.
 */
const FILES: Readonly<Record<string, string>> = {
  'scripts/test/rust-test.test.ts': APPROVED,
  'scripts/test/size-rust.test.ts': APPROVED,
  'scripts/test/rust-workspace.test.ts': APPROVED,
  'scripts/test/readme-rust.test.ts': APPROVED,
  'scripts/test/m21-evidence.test.ts': APPROVED,
  'scripts/test/m19-evidence.test.ts': APPROVED,
  'scripts/test/parity.test.ts': APPROVED,
  'scripts/test/parity-wave3.test.ts': APPROVED,
  'scripts/test/parity-wave4.test.ts': APPROVED,
  'scripts/test/sbom-ports.test.ts': APPROVED,
  // T1b (`lugos-1kj`): FR-GOV28's assertion, which random ciphertext could match.
  'examples/governed-run/governed-run.test.ts': APPROVED,
}

/** Whether `decisions` holds the row dated `date` titled `decision`. */
const hasRow = (text: string, date: string, decision: string) =>
  text.split('\n').some((line) => line.startsWith(`| ${date} | **${decision}`))

/**
 * The problems of the window under FR-RPP0: an M22 entry on a file outside the eleven, or under
 * another row than the file's; before the move, any other task; after it, an M22 entry, or a later
 * milestone's entry under a row that is not a maintainer's. An entry `OUTSIDE_MILESTONES` allows
 * (that file under that maintainer's row) is accepted, as in FR-PRO0.
 */
function windowProblems(window: PinWindow, rows: string, moved: boolean): string[] {
  const problems: string[] = []
  for (const [id, changes] of Object.entries(window)) {
    for (const { task, date, decision } of changes) {
      if (M22_TASK.test(task)) {
        if (moved) {
          problems.push(`${id}: still lists ${task} after the pin moved`)
          continue
        }
        const row = FILES[id]
        if (row === undefined) {
          problems.push(`${id}: outside the files ADR 0027 §7 lets M22 change`)
        } else if (decision !== row || date !== ROW_DATE || !hasRow(rows, date, decision)) {
          problems.push(`${id}: ${task} cites decisions, ${date}, "${decision}", not "${row}"`)
        }
        continue
      }
      if (moved && LATER.test(task)) {
        if (!decision.startsWith('Maintainer:') || !hasRow(rows, date, decision)) {
          problems.push(`${id}: ${task} cites "${decision}", not a maintainer's decisions row`)
        }
        continue
      }
      // An entry OUTSIDE_MILESTONES allows, under its maintainer's row, as FR-PRO0 accepts one.
      if (isAllowedOutside(id, { task, date, decision }) && hasRow(rows, date, decision)) continue
      problems.push(`${id}: changed by ${task}, not an M22 task`)
    }
  }
  return problems
}

/** A file's hash as the base fixture holds it: a `pyproject.toml` with its pin written `<pin>`. */
const baseHash = (path: string, bytes: Buffer, pin: string) =>
  sha256(path.endsWith('/pyproject.toml') ? bytes.toString('utf8').replaceAll(pin, '<pin>') : bytes)

/**
 * The files under `typescript/` and `python/` that differ from M22's base: each named, except a file
 * of `FILES` (by its identity under `typescript/`) that the window lists with an M22 entry, or any
 * file of `FILES` once the pin has `moved` (the move empties the window, and FR-LANG0 then holds
 * it to the new pin record).
 */
function treeProblems(
  files: Readonly<Record<string, string>>,
  hash: (path: string) => string | null,
  window: PinWindow,
  moved = false,
): string[] {
  const problems: string[] = []
  for (const [path, before] of Object.entries(files)) {
    const now = hash(path)
    if (now === before) continue
    const id = path.replace(/^typescript\//, '')
    const listed =
      FILES[id] !== undefined &&
      (moved || (window[id] ?? []).some(({ task }) => M22_TASK.test(task)))
    if (listed) continue
    problems.push(
      now === null
        ? `${path}: removed since M22's base ${base.commit}`
        : `${path}: differs from M22's base ${base.commit}`,
    )
  }
  return problems
}

/** The `[[package]]` entries of a `Cargo.lock`: name, version, source and checksum. */
function lockPackages(lock: string) {
  return lock
    .split('[[package]]')
    .slice(1)
    .map((block) => {
      const field = (key: string) => new RegExp(`^${key} = "([^"]*)"`, 'm').exec(block)?.[1] ?? null
      return {
        name: field('name') ?? '',
        version: field('version') ?? '',
        source: field('source'),
        checksum: field('checksum'),
      }
    })
}

/**
 * The problems of `rust/Cargo.lock` under FR-RPP0 (NFR-RPP2): a registry package (name, version,
 * checksum) the base does not hold, one it holds that is gone, and a member other than the base's
 * and the two M22 adds.
 */
function lockProblems(lock: string, frozen: Pick<Base, 'members' | 'registry'>): string[] {
  const problems: string[] = []
  const packages = lockPackages(lock)
  const registry = packages
    .filter((item) => item.source !== null)
    .map((item) => `${item.name} ${item.version} ${item.checksum}`)
  for (const entry of registry) {
    if (!frozen.registry.includes(entry)) {
      problems.push(
        `rust/Cargo.lock: registry package ${entry} is not in M22's base ${base.commit}`,
      )
    }
  }
  for (const entry of frozen.registry) {
    if (!registry.includes(entry)) {
      problems.push(`rust/Cargo.lock: registry package ${entry} of M22's base is gone`)
    }
  }
  for (const { name } of packages.filter((item) => item.source === null)) {
    if (!frozen.members.includes(name) && !NEW_MEMBERS.includes(name)) {
      problems.push(
        `rust/Cargo.lock: member ${name} is neither M22's base's nor lugos-mcp or lugos-a2a`,
      )
    }
  }
  return problems
}

/**
 * ADR 0027 §7: the amended gate tests that hold a Rust wave-4 literal, and what it is: a call of
 * `presentRustWave4(`, or the unfiltered `const wave4 = { … }` of `size-rust` naming `mcp` and
 * `a2a`.
 */
const LITERALS = [
  'scripts/test/rust-test.test.ts',
  'scripts/test/rust-workspace.test.ts',
  'scripts/test/readme-rust.test.ts',
  'scripts/test/sbom-ports.test.ts',
  'scripts/test/size-rust.test.ts',
]
/** What `exitProblems` reads, so that a test can plant a case. */
type ExitTree = {
  readonly wave: readonly string[]
  readonly present: readonly string[]
  readonly read: (path: string) => string
}
const same = (a: readonly string[], b: readonly string[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

/**
 * The problems at exit: Rust's wave 4 not exactly `mcp` and `a2a` in `parity.ts`, in the crates
 * present or in an amended gate test, and a Rust map whose `out-of-scope` rows are not exactly
 * `a2ui`'s, since M23 ports `ag-ui` and `elysia` (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
 */
function exitProblems(tree: ExitTree): string[] {
  const problems: string[] = []
  const wave = ['mcp', 'a2a']
  if (!same(tree.wave, wave)) problems.push(`RUST_WAVE_4 is ${tree.wave.join(', ')}`)
  if (!same(tree.present, wave)) problems.push(`presentRustWave4 gives ${tree.present.join(', ')}`)
  for (const path of LITERALS) {
    const text = tree.read(path)
    const literal = /const wave4 = \{([^}]*)\}/.exec(text)?.[1]
    if (literal !== undefined) {
      const keys = [...literal.matchAll(/'?([\w-]+)'?:/g)].map((match) => match[1] ?? '')
      if (!same(keys, wave))
        problems.push(`${path}: the Rust wave-4 literal holds ${keys.join(', ')}`)
    } else if (!text.includes('presentRustWave4(')) {
      problems.push(`${path}: no Rust wave-4 literal`)
    }
  }
  const outside = [
    ...tree
      .read('conformance/parity/rust.md')
      .matchAll(/^\| `packages\/([\w-]+)` \| 0 \/ \d+ \| "\*": out-of-scope \|$/gm),
  ].map((match) => match[1] ?? '')
  if (!same(outside, ['a2ui'])) {
    problems.push(`conformance/parity/rust.md: the out-of-scope rows are ${outside.join(', ')}`)
  }
  return problems
}

/** The pin after the move, the record's files and every port manifest. */
type Moved = {
  readonly pin: string
  readonly manifests: Readonly<Record<string, string>>
}

/** The problems once the pin has moved: it is still M21's, or a manifest does not declare it. */
function movedProblems(moved: Moved): string[] {
  const problems: string[] = []
  if (moved.pin === M21_PIN) problems.push(`${WINDOW_FILE}: the pin is still M21's ${M21_PIN}`)
  for (const [path, text] of Object.entries(moved.manifests)) {
    problems.push(
      ...(path.endsWith('Cargo.toml')
        ? cargoReferenceProblems(path, text, moved.pin)
        : pyprojectReferenceProblems(path, text, moved.pin)),
    )
  }
  return problems
}

/** Every port manifest: each crate's `Cargo.toml` and each distribution's `pyproject.toml`. */
function manifests(): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [language, manifest] of [
    ['rust', 'Cargo.toml'],
    ['python', 'pyproject.toml'],
  ] as const) {
    for (const entry of readdirSync(join(REPOSITORY, language), { withFileTypes: true })) {
      const path = `${language}/${entry.name}/${manifest}`
      if (entry.isDirectory() && exists(path)) found[path] = read(path)
    }
  }
  return found
}

/**
 * The languages in which each criterion of M22 has its first red: `gates` for a gate test under
 * `scripts/test/`, `rust` for a crate's test.
 */
const LANGUAGES: Readonly<Record<string, readonly string[]>> = {
  'FR-RPP0': ['gates'],
  'FR-RPP1': ['gates'],
  'FR-RPP2': ['gates'],
  'FR-RPP3': ['gates'],
  'FR-RPP4': ['rust'],
  'FR-RPP5': ['gates', 'rust'],
  'FR-RPP6': ['rust'],
  'FR-RPP7': ['rust'],
  'FR-RPP8': ['rust'],
  'FR-RPP9': ['rust'],
  'FR-RPP10': ['rust'],
  'FR-RPP11': ['rust'],
  'FR-RPP12': ['rust'],
  'FR-RPP13': ['gates', 'rust'],
  'FR-RPP14': ['rust'],
  'FR-RPP15': ['gates', 'rust'],
  'FR-RPP16': ['gates'],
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
      criterion: /^FR-RPP\d+/.exec(cells[0] ?? '')?.[0] ?? cells[0] ?? '',
      language: cells[1] ?? '',
      test: /`([^`]+)`/.exec(cell('First test'))?.[1] ?? '',
      base: cell('Base'),
      assertion: cell('First failing assertion').trim(),
    })
  }
  return rows
}

/**
 * The problems of the record's rows: a criterion outside M22, a language its criterion does not
 * name, a test that does not exist or does not carry the criterion's ID, a base that is not a
 * commit, no first failing assertion; with `complete`, also each criterion and language without
 * a row.
 */
function recordProblems(
  markdown: string,
  readTest: (path: string) => string | null,
  complete: boolean,
): string[] {
  const problems: string[] = []
  const rows = recordRows(markdown)
  for (const { line, criterion, language, test, base: commit, assertion } of rows) {
    const where = `${RECORD}:${line}: ${criterion} (${language})`
    const languages = LANGUAGES[criterion]
    if (languages === undefined) problems.push(`${where}: not a criterion of M22`)
    else if (!languages.includes(language)) problems.push(`${where}: not a language it names`)
    const text = readTest(test)
    if (text === null) problems.push(`${where}: ${test || '(no test)'} does not exist`)
    else if (!text.includes(`${criterion}:`)) problems.push(`${where}: ${test} lacks ${criterion}`)
    if (!/^`[0-9a-f]{7,40}`$/.test(commit)) {
      problems.push(`${where}: base ${commit || '(none)'} is not a commit`)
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
  }
  return problems
}

/** A test file's text, or `null` when it does not exist. */
const readTest = (path: string): string | null => (path !== '' && exists(path) ? read(path) : null)

/** The current hash of a base file, as `baseHash` reads it, or `null` once it is gone. */
const hashOf =
  (pin: string) =>
  (path: string): string | null =>
    exists(path) ? baseHash(path, readFileSync(join(REPOSITORY, path)), pin) : null

describe('M22 evidence', () => {
  it('FR-RPP0: given the tree at each M22 commit, conformance/unpinned.json, the decisions rows and rust/Cargo.lock, when m22-evidence runs, then the window holds M22 entries only, each an M22 task under "Maintainer: M22 approved" on one of its eleven files; while M22 is not done no file under typescript/ or python/ differs from M22’s base and the lock holds the base’s 98 registry packages and no other, its only new entries lugos-mcp and lugos-a2a; at exit Rust’s wave 4 is exactly mcp and a2a in every amended gate test and the Rust map keeps an out-of-scope row for a2ui only; once the pin has moved the window holds no M22 entry and every port manifest declares the pin', async () => {
    expect(base.commit).toBe('33a1867b')
    expect(base.registry.length).toBe(98)
    expect(base.members.length).toBe(11)
    expect(Object.keys(FILES).length).toBe(11)
    expect(hasRow(decisions, ROW_DATE, APPROVED)).toBe(true)
    const pin = readPin(REPOSITORY)
    const moved = pin !== M21_PIN
    const window = readWindow(REPOSITORY)
    const status = m22()?.status ?? ''
    expect(await checkReference(REPOSITORY)).toEqual([])
    expect(windowProblems(window, decisions, moved)).toEqual([])
    if (moved) {
      readPinRecord(REPOSITORY, pin)
      expect(movedProblems({ pin, manifests: manifests() })).toEqual([])
    } else {
      expect(DONE.test(status), 'M22 is done, so the pin has moved').toBe(false)
    }
    if (!DONE.test(status)) {
      expect(treeProblems(base.files, hashOf(pin), window, moved)).toEqual([])
      expect(lockProblems(read('rust/Cargo.lock'), base)).toEqual([])
    }
    if (IN_EXIT.test(status)) {
      expect(
        exitProblems({ wave: RUST_WAVE_4, present: presentRustWave4(REPOSITORY), read }),
      ).toEqual([])
    }

    // Planted windows before the move: M22 entries under the row pass, on a gate test, on the two
    // files OUTSIDE_MILESTONES maps to the crates.io row, and on the example T1b fixes; one under an
    // agent's row, one on a twelfth file, an M23 entry and an M21 entry fail.
    const t1 = { task: 'M22 T1 (lugos-lpi.3.1)', date: ROW_DATE, decision: APPROVED }
    const passing: PinWindow = {
      'scripts/test/size-rust.test.ts': [t1],
      'scripts/test/readme-rust.test.ts': [t1],
      'scripts/test/sbom-ports.test.ts': [t1],
      'examples/governed-run/governed-run.test.ts': [{ ...t1, task: 'M22 T1b (lugos-1kj)' }],
    }
    expect(windowProblems(passing, decisions, false)).toEqual([])
    const agent = '(agent) M22 T1 (`lugos-lpi.3.1`)'
    expect(
      windowProblems(
        {
          'scripts/test/size-rust.test.ts': [{ ...t1, decision: agent }],
          'scripts/test/pin-window.test.ts': [t1],
          'packages/core/src/x.ts': [
            { ...t1, task: 'M23 T1' },
            { ...t1, task: 'M21 T3' },
          ],
        },
        decisions,
        false,
      ),
    ).toEqual([
      `scripts/test/size-rust.test.ts: M22 T1 (lugos-lpi.3.1) cites decisions, 11 Dec, "${agent}", not "${APPROVED}"`,
      'scripts/test/pin-window.test.ts: outside the files ADR 0027 §7 lets M22 change',
      'packages/core/src/x.ts: changed by M23 T1, not an M22 task',
      'packages/core/src/x.ts: changed by M21 T3, not an M22 task',
    ])
    // After the move: an M22 entry left fails; a later milestone's entry passes under a maintainer's
    // row and fails under an agent's.
    expect(
      windowProblems(
        {
          'scripts/test/size-rust.test.ts': [t1],
          'packages/core/src/x.ts': [
            { task: 'M23 T1', date: ROW_DATE, decision: APPROVED },
            { task: 'M23 T2', date: ROW_DATE, decision: agent },
          ],
        },
        decisions,
        true,
      ),
    ).toEqual([
      'scripts/test/size-rust.test.ts: still lists M22 T1 (lugos-lpi.3.1) after the pin moved',
      `packages/core/src/x.ts: M23 T2 cites "${agent}", not a maintainer's decisions row`,
    ])

    // An entry OUTSIDE_MILESTONES allows (that file under that maintainer's row, which decisions
    // holds) passes before and after the move, as FR-PRO0 accepts one; the same task under an
    // agent's row, or on a file OUTSIDE_MILESTONES does not map to that row, fails.
    const [outsideId = '', outsideRow = ''] = Object.entries(OUTSIDE_MILESTONES)[0] ?? []
    const outsideDate =
      decisions
        .split('\n')
        .find((line) => line.includes(` | **${outsideRow}`))
        ?.split(' | ')[0]
        ?.slice(2) ?? ''
    const outside = { task: 'lugos-x.1', date: outsideDate, decision: outsideRow }
    expect(hasRow(decisions, outsideDate, outsideRow)).toBe(true)
    for (const after of [false, true]) {
      expect(windowProblems({ [outsideId]: [outside] }, decisions, after)).toEqual([])
    }
    expect(
      windowProblems(
        {
          [outsideId]: [{ ...outside, decision: '(agent) lugos-x.1' }],
          'packages/core/src/x.ts': [outside],
        },
        decisions,
        true,
      ),
    ).toEqual([
      `${outsideId}: changed by lugos-x.1, not an M22 task`,
      'packages/core/src/x.ts: changed by lugos-x.1, not an M22 task',
    ])

    // Planted trees: a Python file changed, a reference file removed, the example changed while the
    // window lists it (passes) and while it does not (fails); a pyproject.toml whose pin moved passes.
    const files = {
      'python/core/src/lugos/core/__init__.py': 'a',
      'typescript/packages/core/src/index.ts': 'b',
      'typescript/examples/governed-run/governed-run.test.ts': 'c',
      'python/core/pyproject.toml': baseHash(
        'python/core/pyproject.toml',
        Buffer.from('ref 010221ab\n'),
        M21_PIN,
      ),
    }
    const planted = (path: string) =>
      ({
        'python/core/src/lugos/core/__init__.py': 'changed',
        'typescript/examples/governed-run/governed-run.test.ts': 'changed',
        'python/core/pyproject.toml': baseHash(path, Buffer.from('ref 4fe3c2d1\n'), '4fe3c2d1'),
      })[path] ?? null
    expect(treeProblems(files, planted, passing)).toEqual([
      "python/core/src/lugos/core/__init__.py: differs from M22's base 33a1867b",
      "typescript/packages/core/src/index.ts: removed since M22's base 33a1867b",
    ])
    expect(treeProblems(files, planted, {})).toContain(
      "typescript/examples/governed-run/governed-run.test.ts: differs from M22's base 33a1867b",
    )
    expect(treeProblems(files, planted, {}, true)).toEqual(treeProblems(files, planted, passing))

    // Planted locks: the two new members pass; an extra registry package, a registry package at
    // another version and a third new member fail, each named.
    // The base's lock as data, since M23 adds axum's crates and two members to the real one
    // (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved").
    const entry = (line: string) => {
      const [name = '', version = '', checksum = ''] = line.split(' ')
      return `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${checksum}"\n\n`
    }
    const lock = `version = 4\n\n${base.registry.map(entry).join('')}`
    const member = (name: string) => `[[package]]\nname = "${name}"\nversion = "0.1.1"\n\n`
    const withMembers = `${lock}\n${member('lugos-mcp')}${member('lugos-a2a')}`
    expect(lockProblems(withMembers, base)).toEqual([])
    const extra =
      '[[package]]\nname = "tokio"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "abc"\n\n'
    const [first = ''] = base.registry
    const [name = '', version = '', checksum = ''] = first.split(' ')
    const bumped = withMembers.replace(
      `name = "${name}"\nversion = "${version}"`,
      `name = "${name}"\nversion = "${version}9"`,
    )
    expect(lockProblems(`${bumped}${extra}${member('lugos-lpi')}`, base)).toEqual([
      `rust/Cargo.lock: registry package ${name} ${version}9 ${checksum} is not in M22's base 33a1867b`,
      "rust/Cargo.lock: registry package tokio 1.0.0 abc is not in M22's base 33a1867b",
      `rust/Cargo.lock: registry package ${first} of M22's base is gone`,
      "rust/Cargo.lock: member lugos-lpi is neither M22's base's nor lugos-mcp or lugos-a2a",
    ])

    // Planted exit trees: the real amended tests once both crates exist pass; a wave holding a2ui,
    // a literal holding only mcp, a test without a literal and an out-of-scope row left for mcp fail.
    const exitTree: ExitTree = { wave: ['mcp', 'a2a'], present: ['mcp', 'a2a'], read }
    const literalOf = (path: string) =>
      path === 'scripts/test/size-rust.test.ts'
        ? 'const wave4 = { mcp: 1600, a2a: 1250 }'
        : 'presentRustWave4(ROOT)'
    const rustMap = read('conformance/parity/rust.md')
    const goodRead = (path: string) =>
      path === 'conformance/parity/rust.md' ? rustMap : literalOf(path)
    expect(exitProblems({ ...exitTree, read: goodRead })).toEqual([])
    const badRead = (path: string) =>
      path === 'conformance/parity/rust.md'
        ? `${rustMap}| \`packages/mcp\` | 0 / 27 | "*": out-of-scope |\n`
        : path === 'scripts/test/size-rust.test.ts'
          ? 'const wave4 = { mcp: 1600 }'
          : path === 'scripts/test/sbom-ports.test.ts'
            ? 'toHaveLength(11)'
            : literalOf(path)
    expect(exitProblems({ wave: ['mcp', 'a2a', 'a2ui'], present: ['mcp'], read: badRead })).toEqual(
      [
        'RUST_WAVE_4 is mcp, a2a, a2ui',
        'presentRustWave4 gives mcp',
        'scripts/test/sbom-ports.test.ts: no Rust wave-4 literal',
        'scripts/test/size-rust.test.ts: the Rust wave-4 literal holds mcp',
        'conformance/parity/rust.md: the out-of-scope rows are a2ui, mcp',
      ],
    )

    // Planted moves: the pin left at M21's, and a crate manifest that does not follow the pin.
    const toml = (reference: string) => `[package.metadata.lugos]\nreference = "${reference}"\n`
    expect(
      movedProblems({ pin: '4fe3c2d1', manifests: { 'rust/mcp/Cargo.toml': toml('4fe3c2d1') } }),
    ).toEqual([])
    expect(
      movedProblems({ pin: M21_PIN, manifests: { 'rust/mcp/Cargo.toml': toml('33a1867b') } }),
    ).toEqual([
      `${WINDOW_FILE}: the pin is still M21's ${M21_PIN}`,
      `rust/mcp/Cargo.toml: follows reference 33a1867b, but conformance/pin.json names ${M21_PIN}`,
    ])
  })
})

describe('the Rust wave-4 dependencies', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const manifest = (name: string, dependencies: readonly string[], dev: readonly string[] = []) =>
    [
      '[package]',
      `name = "lugos-${name}"`,
      '',
      '[dependencies]',
      ...dependencies.map((dependency) => `${dependency} = "1"`),
      '',
      '[dev-dependencies]',
      ...dev.map((dependency) => `${dependency} = "1"`),
      '',
    ].join('\n')

  it('FR-RPP3: given a planted use of lugos_provider_http in rust/mcp/src, a planted regex dependency of lugos-a2a, a planted std::net use in rust/a2a/src and a planted tokio dependency, when check-deps and check-licences read them, then each fails naming the file and the rule, and the crates as ADR 0027 designs them pass', async () => {
    const graph = parseRustGraph(JSON.parse(read('dependency-graph.json')))
    expect(graph['@lugos/mcp']?.rust).toEqual(['serde', 'serde_json', 'futures'])
    expect(graph['@lugos/a2a']?.rust).toEqual(['serde', 'serde_json', 'futures'])
    expect(graph['@lugos/mcp']?.lugos).toEqual(['@lugos/core', '@lugos/hitl'])
    expect(graph['@lugos/a2a']?.lugos).toEqual(['@lugos/core'])
    // The real crates, once they exist, break no rule.
    const real = await scanRust(REPOSITORY, graph)
    expect(real.filter(({ path }) => /^rust\/(?:mcp|a2a)\//.test(path))).toEqual([])

    root = mkdtempSync(join(tmpdir(), 'lugos-rust-wave4-deps-'))
    const crates = ['serde', 'serde_json', 'futures']
    const designed = () => {
      put(
        'rust/mcp/Cargo.toml',
        manifest('mcp', ['lugos-core', 'lugos-hitl', ...crates], ['lugos-testing']),
      )
      put('rust/mcp/src/lib.rs', 'use lugos_core::Tool;\nuse lugos_hitl::check_elicitation;\n')
      put(
        'rust/a2a/Cargo.toml',
        manifest('a2a', ['lugos-core', ...crates], ['lugos-testing', 'lugos-hitl']),
      )
      put('rust/a2a/src/lib.rs', 'use lugos_core::Tool;\n')
      put('rust/a2a/tests/usage.rs', 'use lugos_hitl::desk;\nuse lugos_testing::fake_model;\n')
    }
    designed()
    expect(await scanRust(root, graph)).toEqual([])

    put('rust/mcp/src/lib.rs', 'use lugos_core::Tool;\nuse lugos_provider_http::HttpTransport;\n')
    put(
      'rust/a2a/Cargo.toml',
      manifest('a2a', ['lugos-core', 'regex', 'tokio', ...crates], ['lugos-testing', 'lugos-hitl']),
    )
    put('rust/a2a/src/lib.rs', 'use lugos_core::Tool;\nuse std::net::TcpStream;\n')
    const reasons = (await scanRust(root, graph)).map(({ path, reason }) => `${path}: ${reason}`)
    expect(reasons).toContainEqual(
      expect.stringMatching(
        /^rust\/a2a\/Cargo\.toml: depends on "regex", which @lugos\/a2a does not list in "rust"/,
      ),
    )
    expect(reasons).toContainEqual(
      expect.stringMatching(
        /^rust\/a2a\/Cargo\.toml: depends on "tokio", which is on the deny-list/,
      ),
    )
    expect(reasons).toContainEqual(
      expect.stringMatching(/^rust\/a2a\/src\/lib\.rs: line 2: .*std::net/),
    )
    expect(reasons).toContainEqual(
      expect.stringMatching(/^rust\/mcp\/src\/lib\.rs: line 2: uses lugos_provider_http: /),
    )
    expect(reasons.length).toBe(4)

    // check-licences refuses tokio in the resolved packages, whoever pulls it.
    const tokio = {
      name: 'tokio',
      version: '1.48.0',
      license: 'MIT',
      source: 'registry+https://github.com/rust-lang/crates.io-index',
    }
    expect(
      checkRustLicences([tokio]).map(({ package: name, reason }) => `${name}: ${reason}`),
    ).toEqual([
      expect.stringMatching(/^tokio: is on the deny-list of async runtimes and network crates/),
    ])
  })
})

/** The Rust protocol clients: their crate, their guide and the function that connects them. */
const PROTOCOL_DOCUMENTS = [
  { crate: 'mcp', guide: 'docs/guides/mcp.md', connect: 'connect_mcp', name: 'MCP' },
  { crate: 'a2a', guide: 'docs/guides/a2a.md', connect: 'connect_a2a', name: 'A2A' },
] as const

/**
 * The text of a Markdown section, from its heading to the next heading of its level or above,
 * lines inside a code fence never read as headings.
 */
const sectionOf = (markdown: string, heading: RegExp): string => {
  let fenced = false
  const levels = markdown.split('\n').map((line) => {
    if (line.startsWith('```')) fenced = !fenced
    return fenced ? 0 : (/^(#+) /.exec(line)?.[1]?.length ?? 0)
  })
  const lines = markdown.split('\n')
  const start = lines.findIndex((line, index) => (levels[index] ?? 0) > 0 && heading.test(line))
  if (start < 0) return ''
  const level = levels[start] ?? 0
  const end = levels.findIndex((found, index) => index > start && found > 0 && found <= level)
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

/**
 * The problems of the Rust protocol documents (FR-RPP15): `rust/README.md` lists both crates in
 * its crate table, no longer says that protocols have no Rust implementation, and its abort note
 * covers the MCP and A2A tool calls; each guide has a Rust section that links the crate's README
 * and names its connecting function.
 */
function protocolDocumentProblems(documents: Readonly<Record<string, string>>): string[] {
  const problems: string[] = []
  const readme = documents['rust/README.md'] ?? ''
  const crates = sectionOf(readme, /^## The crates$/)
  for (const { crate } of PROTOCOL_DOCUMENTS) {
    if (!crates.includes(`| \`lugos-${crate}\` | [\`${crate}/\`](${crate}/README.md) |`)) {
      problems.push(`rust/README.md: the crate table has no lugos-${crate} row`)
    }
  }
  if (/protocols?\b[^.\n]*\bno Rust implementation/i.test(readme)) {
    problems.push('rust/README.md: says that protocols have no Rust implementation')
  }
  const abort = /^- \*\*An abort ends the run at once.*$/m.exec(readme)?.[0] ?? ''
  if (abort === '') problems.push('rust/README.md: no abort note')
  for (const { name } of PROTOCOL_DOCUMENTS) {
    if (abort !== '' && !new RegExp(`\\b${name} tool calls?\\b`).test(abort)) {
      problems.push(`rust/README.md: the abort note does not cover the ${name} tool call`)
    }
  }
  for (const { crate, guide, connect } of PROTOCOL_DOCUMENTS) {
    const rust = sectionOf(documents[guide] ?? '', /^###? In (?:Python and )?Rust$/)
    if (rust === '') {
      problems.push(`${guide}: no Rust section`)
      continue
    }
    if (!rust.includes(`(../../rust/${crate}/README.md)`)) {
      problems.push(`${guide}: the Rust section does not link rust/${crate}/README.md`)
    }
    if (!rust.includes(connect))
      problems.push(`${guide}: the Rust section does not name ${connect}`)
  }
  return problems
}

describe('the Rust protocol documents', () => {
  it('FR-RPP15: given rust/README.md and the MCP and A2A guides, when they are read, then the README lists lugos-mcp and lugos-a2a, no longer says that protocols have no Rust implementation, and its abort note covers the MCP and A2A tool calls, and each guide has a Rust section linking its crate README and naming its connect function; the base README and Python-only guides fail, each named', () => {
    const paths = ['rust/README.md', ...PROTOCOL_DOCUMENTS.map(({ guide }) => guide)]
    const real = Object.fromEntries(paths.map((path) => [path, read(path)]))
    expect(protocolDocumentProblems(real)).toEqual([])

    // Planted: rust/README.md as M22's base left it, and guides with a Python section only.
    const base = [
      '# lugos in Rust',
      '',
      '## The crates',
      '',
      '| Crate | Folder | What it holds |',
      '|---|---|---|',
      '| `lugos-core` | [`core/`](core/README.md) | Agents |',
      '',
      '## What is the same, and what is Rust’s',
      '',
      '- **An abort ends the run at once, and lugos never cancels a running tool.** The tool calls still running are in `RunHandle::residual()`.',
      '',
      '## Non-goals',
      '',
      '- Protocols and web adapters have no Rust implementation.',
      '',
    ].join('\n')
    const python = (connect: string) =>
      [
        '# Guide',
        '',
        '### In Python',
        '',
        `\`${connect}\` in Python.`,
        '',
        '## Failure cases',
      ].join('\n')
    expect(
      protocolDocumentProblems({
        'rust/README.md': base,
        'docs/guides/mcp.md': python('connect_mcp'),
        'docs/guides/a2a.md': python('connect_a2a'),
      }),
    ).toEqual([
      'rust/README.md: the crate table has no lugos-mcp row',
      'rust/README.md: the crate table has no lugos-a2a row',
      'rust/README.md: says that protocols have no Rust implementation',
      'rust/README.md: the abort note does not cover the MCP tool call',
      'rust/README.md: the abort note does not cover the A2A tool call',
      'docs/guides/mcp.md: no Rust section',
      'docs/guides/a2a.md: no Rust section',
    ])
    // A Rust section that links no crate README and names no function; a heading in a fence.
    const vague = [
      '# Guide',
      '',
      '```rust',
      '### In Rust',
      '```',
      '',
      '### In Python and Rust',
      '',
      'Rust has it too.',
      '',
      '## Failure cases',
      '',
      '[`lugos-a2a`](../../rust/a2a/README.md): `connect_a2a`.',
    ].join('\n')
    expect(protocolDocumentProblems({ ...real, 'docs/guides/a2a.md': vague })).toEqual([
      'docs/guides/a2a.md: the Rust section does not link rust/a2a/README.md',
      'docs/guides/a2a.md: the Rust section does not name connect_a2a',
    ])
  })
})

/** The four items T3 moved to the core, as `rust/api/core.txt` declares them (ADR 0027 §2). */
const MOVED_ITEMS = [
  'pub type lugos_core::HttpBody = ',
  'pub struct lugos_core::HttpRequest { … }',
  'pub struct lugos_core::HttpResponse { … }',
  'pub trait lugos_core::HttpTransport: ',
] as const

/** What `apiProblems` reads: a snapshot's text (or `null`) and the Rust usage check's coverage. */
type ApiTree = {
  readonly snapshot: (crate: string) => string | null
  readonly coverage: readonly CrateCoverage[]
}

/**
 * The problems of the public items under FR-RPP13: a protocol crate without its snapshot, an item
 * one of them re-exports that no usage test uses and no exclusion names, a moved item the core's
 * snapshot does not declare, and one provider-http's does not re-export.
 */
function apiProblems(tree: ApiTree): string[] {
  const problems: string[] = []
  for (const crate of ['mcp', 'a2a']) {
    if (tree.snapshot(crate) === null) problems.push(`rust/api/${crate}.txt: no snapshot`)
    const row = tree.coverage.find((entry) => entry.crate === `lugos-${crate}`)
    if (row === undefined) problems.push(`lugos-${crate}: not read by check-usage`)
    for (const item of row?.missing ?? []) {
      problems.push(`lugos-${crate}: ${item} is used by no usage test and not excluded`)
    }
  }
  const core = tree.snapshot('core') ?? ''
  const provider = tree.snapshot('provider-http') ?? ''
  for (const item of MOVED_ITEMS) {
    const name = /lugos_core::(\w+)/.exec(item)?.[1] ?? ''
    if (!core.split('\n').some((line) => line.startsWith(item))) {
      problems.push(`rust/api/core.txt: does not declare ${name}`)
    }
    if (!provider.split('\n').includes(`pub use lugos_provider_http::${name}`)) {
      problems.push(`rust/api/provider-http.txt: does not re-export ${name}`)
    }
  }
  return problems
}

describe('the Rust protocol public items', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('FR-RPP13: given the public items of lugos-mcp and lugos-a2a and the four items moved to the core, when check-usage and check-api --rust read them, then each re-exported item is used by a usage test or excluded with a reason, each crate has its snapshot, the core declares the four items and provider-http re-exports them; a planted unused item, a missing snapshot and a missing moved item fail, each named', () => {
    const snapshot = (crate: string) => {
      const path = `rust/api/${crate}.txt`
      return exists(path) ? read(path) : null
    }
    const real = checkRustUsage(REPOSITORY)
    expect(apiProblems({ snapshot, coverage: real.coverage })).toEqual([])

    // Planted: a crate whose lib.rs re-exports an item no usage test uses, the a2a snapshot gone,
    // and core and provider-http snapshots without HttpTransport.
    root = mkdtempSync(join(tmpdir(), 'lugos-rust-wave4-api-'))
    const put = (path: string, content: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    put('rust/mcp/Cargo.toml', '[package]\nname = "lugos-mcp"\n')
    put('rust/mcp/src/lib.rs', 'pub use runtime::connect::{connect_mcp, McpUnused};\n')
    put('rust/mcp/tests/usage_connect.rs', 'use lugos_mcp::connect_mcp;\nfn f() { connect_mcp; }\n')
    put('rust/a2a/Cargo.toml', '[package]\nname = "lugos-a2a"\n')
    put('rust/a2a/src/lib.rs', 'pub use runtime::connect::connect_a2a;\n')
    put('rust/a2a/tests/usage_connect.rs', 'use lugos_a2a::connect_a2a;\nfn f() { connect_a2a; }\n')
    const planted = checkRustUsage(root)
    expect(planted.problems).toEqual([
      'rust/mcp/src/lib.rs: lugos-mcp re-exports McpUnused, which no Rust usage test uses and rust/mcp/tests/usage/exclusions.json does not exclude with a reason',
    ])
    const without = (text: string, needle: string) =>
      text
        .split('\n')
        .filter((line) => !line.includes(needle))
        .join('\n')
    const plantedSnapshot = (crate: string) =>
      crate === 'a2a'
        ? null
        : crate === 'core' || crate === 'provider-http'
          ? without(snapshot(crate) ?? '', 'HttpTransport')
          : snapshot(crate)
    expect(apiProblems({ snapshot: plantedSnapshot, coverage: planted.coverage })).toEqual([
      'lugos-mcp: McpUnused is used by no usage test and not excluded',
      'rust/api/a2a.txt: no snapshot',
      'rust/api/core.txt: does not declare HttpTransport',
      'rust/api/provider-http.txt: does not re-export HttpTransport',
    ])
  })
})

describe('the M22 red-evidence record', () => {
  it('FR-RPP16: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M22 in one of its languages, a test that exists and carries its ID, the commit it started from and its first failing assertion, and at exit every criterion has a row in each of its languages; check-criteria counts M22’s Rust titles only (A3)', () => {
    expect(exists(RECORD)).toBe(true)
    const ids = m22()?.ids ?? []
    expect(Object.keys(LANGUAGES)).toEqual(ids)
    const record = read(RECORD)
    expect(recordRows(record).length).toBeGreaterThan(0)
    expect(recordProblems(record, readTest, IN_EXIT.test(m22()?.status ?? ''))).toEqual([])

    const planted = [
      '| Criterion | Language | First test | What was missing | Base | First failing assertion |',
      '|---|---|---|---|---|---|',
      '| FR-RPP0 | gates | `scripts/test/m22-evidence.test.ts` | x | `33a1867b` | y |',
      '| FR-RPP1 | gates | `scripts/test/no-such.test.ts` | x | `33a1867b` | y |',
      '| FR-RPP3 | gates | `scripts/test/m21-evidence.test.ts` | x | `33a1867b` | y |',
      '| FR-RPP6 | gates | `scripts/test/m22-evidence.test.ts` | x | `33a1867b` | y |',
      '| FR-RPP99 | gates | `scripts/test/m22-evidence.test.ts` | x | `33a1867b` | y |',
      '| FR-RPP16 | gates | `scripts/test/m22-evidence.test.ts` | x | `HEAD` |  |',
      '',
      'A paragraph ends the table; a row after it without a header is not read.',
      '',
      '| FR-RPP7 | rust | `no/such/test.rs` | x | `33a1867b` | y |',
      '',
    ].join('\n')
    const problems = recordProblems(planted, readTest, true)
    expect(problems.slice(0, 8)).toEqual([
      `${RECORD}:4: FR-RPP1 (gates): scripts/test/no-such.test.ts does not exist`,
      `${RECORD}:5: FR-RPP3 (gates): scripts/test/m21-evidence.test.ts lacks FR-RPP3`,
      `${RECORD}:6: FR-RPP6 (gates): not a language it names`,
      `${RECORD}:6: FR-RPP6 (gates): scripts/test/m22-evidence.test.ts lacks FR-RPP6`,
      `${RECORD}:7: FR-RPP99 (gates): not a criterion of M22`,
      `${RECORD}:7: FR-RPP99 (gates): scripts/test/m22-evidence.test.ts lacks FR-RPP99`,
      `${RECORD}:8: FR-RPP16 (gates): base \`HEAD\` is not a commit`,
      `${RECORD}:8: FR-RPP16 (gates): no first failing assertion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-RPP7 (rust)`)
    expect(problems).toContain(`${RECORD}: no row for FR-RPP5 (gates)`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-RPP0 (gates)`)
    expect(recordProblems(planted, readTest, false)).toEqual(problems.slice(0, 8))

    // A3: M22's line **Implementations:** rust lets a Rust title cover its criteria, not a Python one.
    expect(parseImplementations(plan).get('M22')).toEqual(['rust'])
    const title =
      'FR-RPP7: given a transport that returns Err, when connect_mcp runs, then mcp_unavailable'
    expect(
      countedTitles(plan, [
        { language: 'rust', title },
        { language: 'python', title },
      ]),
    ).toEqual([title])
  })
})
