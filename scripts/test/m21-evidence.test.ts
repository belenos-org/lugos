// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M21 (ADR 0026). FR-PMD0: while the pin is M20's `311895a3`, the pin window holds
// M20's 67 files with the entries M21's base `b9faf5f1` gave them, and M21 entries only, each an
// `M21 T…` task under the maintainer's row "Maintainer: M21 approved" on a file of ADR 0026 §7's
// list (or under the later maintainer's row that names the file); a file M20 listed that changes
// again since M21's base has its M21 entry too. While M21 is not done, every file of the corpus at
// M20's base is unchanged (a new release directory is accepted, ADR 0023 Q5) and `python/uv.lock`
// and `rust/Cargo.lock` equal M21's base (NFR-PMD2); the fixture `m21-base-b9faf5f1.json` holds
// that window, the SHA-256 of each file it lists and of the two lock files, captured with `git
// show`. Once the pin has moved (M21 in exit, the data-only move of T14): the pin is none of the
// earlier pins, the window holds no M20 or M21 entry (a later milestone's entry under a
// `Maintainer:` row is accepted, as FR-PRO0 accepts one, and so is an entry `OUTSIDE_MILESTONES`
// allows, before or after the move), the pin record holds every reference test
// file M20 and M21 listed, and every port manifest declares the pin; once M21 is done the pin has
// moved. FR-PMD15: once the pin has moved, each parity map has a row for every reference test file
// M20 and M21 listed, their strict entries ported or a divergence (a `ts-only` gap only for the
// browser's opaque redirect), no gap pending, each package they touch at 90 % of its counted usage
// entries ported or more, and each map's total the spec suite's. FR-PMD16: the size targets and tripwires of ADR 0026 §11 (Q2), each port package within
// its tripwire, each TypeScript package within its target. FR-PMD17: the new public names of both
// ports, each used (not only excluded) by a usage test and, for the members, shown by one and named
// in its API snapshot; a name already exported is checked at each commit, every name at exit.
// FR-PMD18: the red-evidence record `docs/context/usage/m21-red-evidence.md`, one row per criterion
// and language, complete at exit. FR-PMD21: the Python README and AGENTS.md say what PyPI holds,
// and the matrix's media bullet says what reads a media record; checked on the tree at exit. This
// file is new after the pin `311895a3`.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cargoReferenceProblems, pyprojectReferenceProblems } from '../lib/compatibility.ts'
import { parseMilestones } from '../lib/criteria.ts'
import { REPOSITORY, referenceFile } from '../lib/layout.ts'
import { languageWaveOf, parseParityMap, type SuiteFile, uncountedUsageGap } from '../lib/parity.ts'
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
import { measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'
import {
  type LanguageSize,
  measurePython,
  measureRust,
  SIZE_TARGETS_PY,
  SIZE_TARGETS_RS,
  SIZE_TRIPWIRES_PY,
  SIZE_TRIPWIRES_RS,
} from '../lib/size-languages.ts'
import { checkPythonUsage } from '../lib/usage-python.ts'
import { checkRustUsage } from '../lib/usage-rust.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const IN_EXIT = /^(?:in exit|done)\b/i
const DONE = /^done\b/i
const RECORD = 'docs/context/usage/m21-red-evidence.md'

/** The pin M20 left, which M21 keeps until its data-only move (ADR 0026 §7). */
const M20_PIN = '311895a3'
/** The pins before M21's move: the records of `scripts/test/fixtures/` at M21's base. */
const EARLIER_PINS = [
  'd93b935',
  '056c8083',
  '6d6eaf7e',
  '90685289',
  '90cce01e',
  '91128970',
  'a912c290',
  'af167225',
  'b09d3264',
  M20_PIN,
]
/** M21's base: M20's window there, the SHA-256 of each file it lists and of the lock files. */
const BASE = 'scripts/test/fixtures/m21-base-b9faf5f1.json'
type Base = {
  readonly commit: string
  readonly window: PinWindow
  readonly files: Readonly<Record<string, string>>
  readonly locks: Readonly<Record<string, string>>
}
/** M20's base: the corpus files there (`m20-evidence.test.ts`, FR-MED0). */
const M20_BASE = 'scripts/test/fixtures/m20-base-b4e3018d.json'
const APPROVED = 'Maintainer: M21 approved'
const ROW_DATE = '10 Dec'
const M20_TASK = /^M20 T\d+/
const M21_TASK = /^M21 T\d+[a-z]?\b/
const LATER = /^M(?:2[2-9]|[3-9]\d|1\d\d)\b/

/**
 * ADR 0026 §7: the covered files M21 may change through the window, each with the maintainer's
 * row its entries cite. A later maintainer's row that names a file adds it here with that row.
 */
const FILES: Readonly<Record<string, string>> = {
  'packages/ag-ui/src/domain/mapping.ts': APPROVED,
  'packages/ag-ui/test/unit/run-finished-result.test.ts': APPROVED,
  'packages/provider-http/src/transport/http.ts': APPROVED,
  'packages/provider-http/test/endpoints/redirects.test.ts': APPROVED,
  'scripts/test/size-languages.test.ts': APPROVED,
  'scripts/test/size-rust.test.ts': APPROVED,
  'scripts/test/parity-wave3.test.ts': APPROVED,
}

/** Whether `decisions` holds the row dated `date` titled `decision`. */
const hasRow = (decisions: string, date: string, decision: string) =>
  decisions.split('\n').some((line) => line.startsWith(`| ${date} | **${decision}`))

/**
 * The problems of the window's entries that are not M20's: an M21 entry on a file outside ADR 0026
 * §7's list or under another row than the file's; before the move, any other task; after it, an
 * M21 entry, or a later milestone's entry under a row that is not a maintainer's. An entry
 * `OUTSIDE_MILESTONES` allows (that file under that maintainer's row) is accepted, as in FR-PRO0.
 */
function windowProblems(window: PinWindow, decisions: string, moved: boolean): string[] {
  const problems: string[] = []
  for (const [id, changes] of Object.entries(window)) {
    for (const { task, date, decision } of changes) {
      if (M20_TASK.test(task)) {
        if (moved) problems.push(`${id}: still lists ${task} after the pin moved`)
        continue
      }
      if (M21_TASK.test(task)) {
        if (moved) {
          problems.push(`${id}: still lists ${task} after the pin moved`)
          continue
        }
        const row = FILES[id]
        if (row === undefined) {
          problems.push(`${id}: outside the files ADR 0026 §7 lets M21 change`)
        } else if (decision !== row || date !== ROW_DATE || !hasRow(decisions, date, decision)) {
          problems.push(`${id}: ${task} cites decisions, ${date}, "${decision}", not "${row}"`)
        }
        continue
      }
      if (moved && LATER.test(task)) {
        if (!decision.startsWith('Maintainer:') || !hasRow(decisions, date, decision)) {
          problems.push(`${id}: ${task} cites "${decision}", not a maintainer's decisions row`)
        }
        continue
      }
      // An entry OUTSIDE_MILESTONES allows, under its maintainer's row, as FR-PRO0 accepts one.
      if (isAllowedOutside(id, { task, date, decision }) && hasRow(decisions, date, decision))
        continue
      problems.push(`${id}: changed by ${task}, not an M21 task`)
    }
  }
  return problems
}

/** The problems of M20's entries against M21's base: each file keeps exactly its M20 entries. */
function m20Problems(window: PinWindow, base: PinWindow): string[] {
  const problems: string[] = []
  const ids = [...new Set([...Object.keys(base), ...Object.keys(window)])].sort()
  for (const id of ids) {
    const now = (window[id] ?? []).filter(({ task }) => M20_TASK.test(task))
    const before = base[id] ?? []
    if (JSON.stringify(now) === JSON.stringify(before)) continue
    problems.push(
      before.length === 0
        ? `${id}: an M20 entry M21's base b9faf5f1 does not hold`
        : `${id}: its M20 entries differ from those of M21's base b9faf5f1`,
    )
  }
  return problems
}

/** The files M20 listed that changed since M21's base without an M21 entry. */
function againProblems(
  window: PinWindow,
  base: Readonly<Record<string, string>>,
  hash: (id: string) => string | null,
): string[] {
  const problems: string[] = []
  for (const [id, before] of Object.entries(base)) {
    if (hash(id) === before) continue
    if (!(window[id] ?? []).some(({ task }) => M21_TASK.test(task))) {
      problems.push(`${id}: changed since M21's base b9faf5f1 without an M21 entry`)
    }
  }
  return problems
}

/** The release directory of a corpus path (`conformance/corpus/<release>/`). */
const releaseOf = (path: string) => /^conformance\/corpus\/[^/]+\//.exec(path)?.[0] ?? ''

/**
 * The problems of the frozen files while M21 is not done: a corpus file of M20's base changed or
 * removed, a new file in one of its release directories (a new release directory is accepted),
 * and a lock file that differs from M21's base.
 */
function frozenProblems(
  corpus: Readonly<Record<string, string>>,
  locks: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): string[] {
  const problems: string[] = []
  const releases = new Set(Object.keys(corpus).map(releaseOf))
  const paths = [...new Set([...Object.keys(corpus), ...Object.keys(current)])]
  for (const path of paths.filter((each) => each.startsWith('conformance/corpus/')).sort()) {
    const before = corpus[path]
    const now = current[path]
    if (before === now) continue
    if (before === undefined) {
      if (releases.has(releaseOf(path))) {
        problems.push(`${path}: new since M20's base b4e3018d in one of its release directories`)
      }
    } else {
      const what = now === undefined ? 'removed since' : 'differs from'
      problems.push(`${path}: ${what} M20's base b4e3018d`)
    }
  }
  for (const [path, before] of Object.entries(locks)) {
    if (current[path] !== before) {
      problems.push(`${path}: differs from M21's base b9faf5f1 (no new dependency, NFR-PMD2)`)
    }
  }
  return problems
}

/** What the after-move rules read, so that a test can plant a case. */
type Moved = {
  readonly pin: string
  /** The identities the pin's record holds. */
  readonly recorded: ReadonlySet<string>
  /** The port manifests, each path with its text. */
  readonly manifests: Readonly<Record<string, string>>
}

/**
 * The problems of the tree once the pin has moved: a pin that is not after M20's, a reference test
 * file M20 or M21 listed that the record does not hold, a port manifest that declares another pin.
 */
function movedProblems(moved: Moved, base: PinWindow): string[] {
  const problems: string[] = []
  if (EARLIER_PINS.includes(moved.pin)) {
    problems.push(`${WINDOW_FILE}: the pin ${moved.pin} is not a commit after 7a6eca59`)
  }
  const tests = [...Object.keys(base), ...Object.keys(FILES)].filter((id) =>
    /^packages\/[^/]+\/test\//.test(id),
  )
  for (const id of [...new Set(tests)].sort()) {
    if (!moved.recorded.has(id)) problems.push(`${id}: not in the pin record of ${moved.pin}`)
  }
  for (const [path, text] of Object.entries(moved.manifests)) {
    problems.push(
      ...(path.endsWith('Cargo.toml')
        ? cargoReferenceProblems(path, text, moved.pin)
        : pyprojectReferenceProblems(path, text, moved.pin)),
    )
  }
  return problems
}

/** The SHA-256 of every file under `conformance/corpus/`, and of the two lock files. */
function currentFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  for (const entry of readdirSync(join(REPOSITORY, 'conformance/corpus'), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name).slice(REPOSITORY.length + 1)
    files[path] = sha256(readFileSync(join(REPOSITORY, path)))
  }
  for (const path of ['python/uv.lock', 'rust/Cargo.lock']) files[path] = sha256(read(path))
  return files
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

/** ADR 0026 §11 (Q2): the target of every port package. */
const TARGETS = {
  python: {
    core: 3600,
    // Raised from 3,050 for the run-handle contract, the maintainer's answer of 11 Dec (ADR 0028 §4; decisions, 11 Dec, "Maintainer: lugos-9tm.16 testing size (ADR 0028 §4)").
    testing: 3100,
    'provider-http': 2200,
    tools: 650,
    hitl: 1900,
    rag: 650,
    evals: 2000,
    otel: 950,
    context: 320,
    models: 500,
    governance: 1750,
    a2ui: 700,
    'ag-ui': 1900,
    mcp: 1200,
    a2a: 850,
  },
  rust: {
    // Raised from 4,200 for the moved HTTP transport, the maintainer's Q4 of 11 Dec (amended in M22 T1, ADR 0027 §7 and §8; decisions, 11 Dec, "Maintainer: M22 approved").
    core: 4230,
    testing: 3800,
    'provider-http': 2800,
    tools: 850,
    hitl: 2300,
    rag: 1000,
    evals: 2450,
    otel: 1250,
    context: 500,
    models: 720,
    governance: 2300,
  },
} as const
/**
 * ADR 0026 §11 (Q2): the tripwire of every port package: Python core 3,550, Rust core 4,150 and
 * Rust context 460 new, the others as the doc comments of `size-languages.ts` and
 * `SIZE_TRIPWIRES_PY` and `SIZE_TRIPWIRES_RS` give them at M21's base; Rust core 4,180 since ADR
 * 0027 §8 (amended in M22 T1, ADR 0027 §7 and §8; decisions, 11 Dec, "Maintainer: M22 approved");
 * Rust testing 3,740, raised from 3,720 for `lugos-9tm.18` (ADR 0026 §11, amendment of 11 Dec;
 * decisions, 11 Dec, "Maintainer: lugos-9tm.12 version window and lugos-9tm.18 Rust testing
 * tripwire"); Rust core 4,230, raised from 4,180 to its target for `lugos-hkn` and `lugos-8d1` (ADR
 * 0027 §8, amendment of 12 Dec; decisions, 12 Dec, "Maintainer: reference window for lugos-hkn and
 * lugos-8d1, Rust core tripwire").
 */
const TRIPWIRES: Readonly<Record<'python' | 'rust', Readonly<Record<string, number>>>> = {
  python: {
    core: 3550,
    // Raised from 2,950 with its target, ADR 0028 §4 (decisions, 11 Dec, "Maintainer: lugos-9tm.16 testing size (ADR 0028 §4)").
    testing: 3100,
    'provider-http': 2050,
    tools: 600,
    hitl: 1780,
    rag: 580,
    evals: 1950,
    otel: 880,
    context: 260,
    models: 430,
    governance: 1550,
    a2ui: 600,
    'ag-ui': 1700,
    mcp: 1050,
    a2a: 750,
  },
  rust: {
    core: 4230,
    testing: 3740,
    'provider-http': 2650,
    tools: 820,
    hitl: 2150,
    rag: 950,
    evals: 2350,
    otel: 1160,
    context: 460,
    models: 670,
    governance: 2050,
  },
}

/** A TypeScript package as measured. */
type Measured = {
  readonly directory: string
  readonly lines: number
  readonly target: number | null
}

/**
 * The problems of the sizes under FR-PMD16: a port package above its tripwire or with none, a
 * TypeScript package above its target.
 */
function sizeProblems(ports: readonly LanguageSize[], typescript: readonly Measured[]): string[] {
  const problems: string[] = []
  for (const { language, directory, lines } of ports) {
    // A package ADR 0026 §11 does not name is read against its language's tripwires, a later
    // milestone's: Rust's since M22, Python's since M23 (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const tripwire =
      TRIPWIRES[language][directory] ??
      (language === 'rust' ? SIZE_TRIPWIRES_RS : SIZE_TRIPWIRES_PY)[directory]
    if (tripwire === undefined) problems.push(`${language}/${directory}: no M21 tripwire`)
    else if (lines > tripwire) {
      problems.push(
        `${language}/${directory}: ${lines} non-test lines, above its M21 tripwire of ${tripwire} (ADR 0009: the task stops and reports)`,
      )
    }
  }
  for (const { directory, lines, target } of typescript) {
    if (target !== null && lines > target) {
      problems.push(`packages/${directory}: ${lines} non-test lines, above its target of ${target}`)
    }
  }
  return problems
}

/** FR-PMD17: the new exports of each port, by package (Python) or crate (Rust). */
const NEW_EXPORTS: Readonly<
  Record<'python' | 'rust', Readonly<Record<string, readonly string[]>>>
> = {
  python: {
    'python/core': [
      'ContentPart',
      'FilePart',
      'ImagePart',
      'MEDIA_TOKENS',
      'RunInput',
      'is_tool_content',
      'tool_content',
    ],
  },
  rust: {
    'lugos-core': [
      'FilePart',
      'ImagePart',
      'MEDIA_TOKENS',
      'RunInput',
      'is_tool_content',
      'request_byte_length_with',
      'tool_content',
    ],
  },
}

/**
 * FR-PMD17: the new members, which are no export of their own: each shown by a usage test of
 * `usage` (a package folder) whose text matches `shown`, and named in the API snapshot `api` by
 * `named` (Rust's snapshot lists no enum variant: those have no `api`).
 */
const NEW_MEMBERS: readonly {
  readonly what: string
  readonly usage: string
  readonly shown: RegExp
  readonly api?: string
  readonly named?: RegExp
}[] = [
  {
    what: 'Python: the content kind',
    usage: 'python/core',
    shown: /kind\s*==\s*["']content["']/,
    api: 'python/api/core.pyi',
    named: /ToolResultKind: TypeAlias = Literal\[[^\]]*"content"/,
  },
  {
    what: 'Python: the attached outcome',
    usage: 'python/core',
    shown: /["']attached["']/,
    api: 'python/api/core.pyi',
    named: /"attached"/,
  },
  {
    what: 'Python: mapping_unsupported',
    usage: 'python/provider-http',
    shown: /["']mapping_unsupported["']/,
    api: 'python/api/provider-http.pyi',
    named: /"mapping_unsupported"/,
  },
  {
    what: 'Python: the budget’s media_tokens',
    usage: 'python/core',
    shown: /Budget\([^)]*\bmedia_tokens=/,
    api: 'python/api/core.pyi',
    named: /\bmedia_tokens: int\b/,
  },
  {
    what: 'Python: compaction’s media_tokens',
    usage: 'python/context',
    shown: /compaction\([\s\S]*?\bmedia_tokens=/,
    api: 'python/api/context.pyi',
    named: /def compaction\([^\n]*\bmedia_tokens\b/,
  },
  {
    what: 'Python: request_byte_length’s option',
    usage: 'python/core',
    shown: /request_byte_length\([^)]*\bmedia_tokens=/,
    api: 'python/api/core.pyi',
    named: /def request_byte_length\([^\n]*\bmedia_tokens\b/,
  },
  { what: 'Rust: the content kind', usage: 'rust/core', shown: /ToolResultKind::Content\b/ },
  { what: 'Rust: the attached outcome', usage: 'rust/core', shown: /SettledOutcome::Attached\b/ },
  {
    what: 'Rust: mapping_unsupported',
    usage: 'rust/provider-http',
    shown: /ProviderErrorCode::MappingUnsupported\b/,
  },
  {
    what: 'Rust: the budget’s media_tokens',
    usage: 'rust/core',
    shown: /\bmedia_tokens\b/,
    api: 'rust/api/core.txt',
    named: /Budget::media_tokens\b/,
  },
  {
    what: 'Rust: compaction’s media_tokens',
    usage: 'rust/context',
    shown: /\bmedia_tokens\b/,
    api: 'rust/api/context.txt',
    named: /\bmedia_tokens\b/,
  },
  {
    what: 'Rust: request_byte_length’s option',
    usage: 'rust/core',
    // Rust has no optional argument: the option is `request_byte_length_with` (M21 T7).
    shown: /request_byte_length_with\(/,
    api: 'rust/api/core.txt',
    named: /request_byte_length_with\([^\n]*\bmedia_tokens\b/,
  },
]

/** A package's or crate's usage row: the names it exports, and those a usage test uses. */
type UsageRow = {
  readonly name: string
  readonly exported: readonly string[]
  readonly used: readonly string[]
}

/** What `usageProblems` reads, so that a test can plant a case. */
type UsageTree = {
  readonly python: readonly UsageRow[]
  readonly rust: readonly UsageRow[]
  /** The text of every usage test of a package folder (`python/core`, `rust/core`), joined. */
  readonly usage: (folder: string) => string
  readonly api: (path: string) => string
}

/**
 * The problems of the new names under FR-PMD17: an exported new name no usage test uses (an
 * exclusion does not count); with `complete`, also a new name not exported, a member no usage
 * test shows, or one its API snapshot does not name.
 */
function usageProblems(tree: UsageTree, complete: boolean): string[] {
  const problems: string[] = []
  for (const language of ['python', 'rust'] as const) {
    for (const [name, exports] of Object.entries(NEW_EXPORTS[language])) {
      const row = tree[language].find((each) => each.name === name)
      for (const exported of exports) {
        if (!row?.exported.includes(exported)) {
          if (complete) problems.push(`${name}: ${exported} is not exported`)
        } else if (!row.used.includes(exported)) {
          problems.push(`${name}: ${exported} is used by no usage test`)
        }
      }
    }
  }
  if (!complete) return problems
  for (const { what, usage, shown, api, named } of NEW_MEMBERS) {
    if (!shown.test(tree.usage(usage))) {
      problems.push(`${what}: no usage test of ${usage} shows it (${shown})`)
    }
    if (api !== undefined && named !== undefined && !named.test(tree.api(api))) {
      problems.push(`${what}: ${api} does not name it`)
    }
  }
  return problems
}

/** The text of every usage test of a package folder: `tests/usage/**.py` or `tests/usage_*.rs`. */
function usageText(folder: string): string {
  const python = folder.startsWith('python/')
  const directory = join(REPOSITORY, folder, python ? 'tests/usage' : 'tests')
  if (!existsSync(directory)) return ''
  return readdirSync(directory, { recursive: python, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && (python ? entry.name.endsWith('.py') : /^usage_.*\.rs$/.test(entry.name)),
    )
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
    .join('\n')
}

/**
 * The languages in which each criterion of M21 has its first red: `gates` for a gate test under
 * `scripts/test/`, `typescript` for a reference test, `python` and `rust` for a port's test (the
 * `*.check.ts` of FR-PMD14 count for the language they drive).
 */
const LANGUAGES: Readonly<Record<string, readonly string[]>> = {
  'FR-PMD0': ['gates'],
  'FR-PMD1': ['gates'],
  'FR-PMD2': ['python', 'rust'],
  'FR-PMD3': ['python', 'rust'],
  'FR-PMD4': ['python', 'rust'],
  'FR-PMD5': ['python', 'rust'],
  'FR-PMD6': ['python', 'rust'],
  'FR-PMD7': ['gates', 'python', 'rust'],
  'FR-PMD8': ['python', 'rust'],
  'FR-PMD9': ['python', 'rust'],
  'FR-PMD10': ['python', 'rust'],
  'FR-PMD11': ['python', 'rust'],
  'FR-PMD12': ['python', 'rust'],
  'FR-PMD13': ['python', 'rust'],
  'FR-PMD14': ['python', 'rust'],
  'FR-PMD15': ['gates'],
  'FR-PMD16': ['gates'],
  'FR-PMD17': ['gates'],
  'FR-PMD18': ['gates'],
  'FR-PMD19': ['typescript', 'python'],
  'FR-PMD20': ['typescript', 'python', 'rust'],
  'FR-PMD21': ['gates'],
  'FR-PMD22': ['python', 'rust'],
  'FR-PMD23': ['python', 'rust'],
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
      criterion: /^FR-PMD\d+/.exec(cells[0] ?? '')?.[0] ?? cells[0] ?? '',
      language: cells[1] ?? '',
      test: /`([^`]+)`/.exec(cell('First test'))?.[1] ?? '',
      base: cell('Base'),
      assertion: cell('First failing assertion').trim(),
    })
  }
  return rows
}

/**
 * The problems of the record's rows: a criterion outside M21, a language its criterion does not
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
  for (const { line, criterion, language, test, base, assertion } of rows) {
    const where = `${RECORD}:${line}: ${criterion} (${language})`
    const languages = LANGUAGES[criterion]
    if (languages === undefined) problems.push(`${where}: not a criterion of M21`)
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
  }
  return problems
}

/** The folders whose entries are ported or a divergence (FR-LANG13), as `check-parity` reads them. */
const STRICT = ['acceptance', 'unit', 'conformance', 'contracts', 'endpoints']
/** A reference test entry: its file and the text a port carries. */
type Entry = { readonly file: string; readonly title: string }
/**
 * FR-PMD15: the one entry M20 and M21 added that may take a `ts-only` gap, a platform mechanism the
 * ports lack (the browser's opaque redirect, ADR 0026 §10).
 */
const TS_ONLY_ALLOWED: readonly Entry[] = [
  {
    file: 'packages/provider-http/test/endpoints/redirects.test.ts',
    title:
      'FR-PMD20: given the provider’s %s model in a browser, whose fetch answers an opaque redirect under redirect: manual, with maxRetries 1, when it is called, then one request is sent and the call fails with a ProviderError provider_error of status 0, not retryable',
  },
]

/** What `parityProblems` reads, so that a test can plant a case. */
type ParityTree = {
  readonly suite: readonly SuiteFile[]
  readonly maps: Readonly<Record<'python' | 'rust', string>>
  /** The reference test files M20 and M21 listed. */
  readonly tests: readonly string[]
  /** The `D-n` rows of `conformance/divergences.md`. */
  readonly divergences: readonly string[]
  /**
   * M22's status: while it is neither in exit nor done, a `pending` gap of a Rust wave-4 row
   * (`mcp`, `a2a`) is M22's to close, not a problem (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
   */
  readonly m22?: string | null
  /** M23's status, read in the same way for Rust's wave-5 rows (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved"). */
  readonly m23?: string | null
}

/**
 * The problems of the parity maps after the move under FR-PMD15: an M20 or M21 reference test file
 * without its row (or its package's out-of-scope row in a language that leaves the package out); a
 * `pending` gap anywhere, except in a Rust wave-4 row while M22 is neither in exit nor done,
 * and in a wave-5 row while M23 is neither, whose usage share is not read either; a strict entry of those files neither ported nor a divergence naming a
 * row, a `ts-only` gap allowed only for `TS_ONLY_ALLOWED`; a usage gap of those files that is
 * neither `ts-only` nor a divergence; a package those files touch with less than 90 % of its
 * counted usage entries ported; a map whose total differs from the spec suite's.
 */
function parityProblems({
  suite,
  maps,
  tests,
  divergences,
  m22 = null,
  m23 = null,
}: ParityTree): string[] {
  const problems: string[] = []
  const packageOf = (path: string) => path.split('/')[1] ?? ''
  const suiteTotal = suite.reduce((sum, file) => sum + file.entries.length, 0)
  for (const language of ['python', 'rust'] as const) {
    const map = `conformance/parity/${language}.md`
    const { rows } = parseParityMap(maps[language])
    const inScope = (path: string) => languageWaveOf(path, language) !== null
    for (const row of rows) {
      const where = `${map}:${row.line}: ${row.file}`
      const folder = row.file.split('/')[3] ?? ''
      const wave = language === 'rust' ? languageWaveOf(row.file, 'rust') : null
      const open =
        (wave === 4 && !IN_EXIT.test(m22 ?? '')) || (wave === 5 && !IN_EXIT.test(m23 ?? ''))
      for (const { title, reason } of row.gaps) {
        if (reason.startsWith('pending')) {
          if (open) continue
          problems.push(`${where}: "${title}" is pending`)
        }
        if (!tests.includes(row.file)) continue
        const divergence = /^divergence (D-\d+)$/.exec(reason)?.[1]
        if (divergence !== undefined && !divergences.includes(divergence)) {
          problems.push(`${where}: ${divergence} names no row of conformance/divergences.md`)
        }
        const allowed = TS_ONLY_ALLOWED.some(
          (entry) => entry.file === row.file && entry.title === title,
        )
        if (STRICT.includes(folder) && divergence === undefined) {
          if (!(allowed && reason.startsWith('ts-only: '))) {
            problems.push(`${where}: "${title}" is a strict entry neither ported nor a divergence`)
          }
        }
        if (folder === 'usage' && !uncountedUsageGap(reason)) {
          problems.push(
            `${where}: "${title}" is a usage entry neither ported, ts-only nor a divergence`,
          )
        }
      }
    }
    const named = new Set(rows.map((row) => row.file))
    for (const id of tests) {
      const row = inScope(id) ? id : `packages/${packageOf(id)}`
      if (!named.has(row)) problems.push(`${map}: ${row}: missing row`)
    }
    const wave5Open = (path: string) =>
      language === 'rust' && languageWaveOf(path, 'rust') === 5 && !IN_EXIT.test(m23 ?? '')
    const read5 = tests.filter((path) => inScope(path) && !wave5Open(path))
    const touched = [...new Set(read5.map(packageOf))].sort()
    for (const pkg of touched) {
      let ported = 0
      let counted = 0
      for (const row of rows) {
        if (packageOf(row.file) !== pkg || row.file.split('/')[3] !== 'usage') continue
        ported += row.ported
        counted += row.total - row.gaps.filter((gap) => uncountedUsageGap(gap.reason)).length
      }
      if (ported < 0.9 * counted) {
        problems.push(
          `${map}: ${pkg}: ${ported} of ${counted} counted usage entries ported, under 90 %`,
        )
      }
    }
    const total = rows.reduce((sum, row) => sum + row.total, 0)
    if (total !== suiteTotal) {
      problems.push(`${map}: ${total} entries in its rows, the spec suite lists ${suiteTotal}`)
    }
  }
  return problems
}

/** The documents FR-PMD21 reads. */
type Documents = { readonly readme: string; readonly agents: string; readonly matrix: string }

/** The text of a Markdown section, from its `## ` heading to the next. */
const section = (markdown: string, heading: string) =>
  new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(markdown)?.[1] ?? ''

/**
 * The problems of the documents under FR-PMD21: the Python README's status line and install
 * section that do not say that 0.1.0 is on PyPI, a status that does not say the wave-4 packages
 * are not, a "not published" (other than theirs) or a "TBD"; `python/AGENTS.md` saying that
 * nothing is published; the matrix's media bullet not naming Python 0.1.0 and Rust 0.1.1 as
 * refusing a media record and the repository's code as reading it.
 */
function documentProblems({ readme, agents, matrix }: Documents): string[] {
  const problems: string[] = []
  const status = /^> \*\*Status:.*$/m.exec(readme)?.[0] ?? ''
  const install = section(readme, 'Install')
  for (const [where, text] of [
    ['status line', status],
    ['install section', install],
  ] as const) {
    if (!/\b0\.1\.0\b/.test(text) || !/\bPyPI\b/.test(text)) {
      problems.push(`python/README.md: the ${where} does not say that 0.1.0 is on PyPI`)
    }
    if (/(?<!wave-4 packages are )not published|\bTBD\b/i.test(text)) {
      problems.push(`python/README.md: the ${where} says "not published" or "TBD"`)
    }
  }
  if (!/wave-4 packages are not/.test(status)) {
    problems.push(
      'python/README.md: the status line does not say the wave-4 packages are not on PyPI',
    )
  }
  if (/nothing is published/i.test(agents)) {
    problems.push('python/AGENTS.md: says that nothing is published')
  }
  const bullet = /^- \*\*Images, files and tool content:\*\*.*$/m.exec(matrix)?.[0] ?? ''
  if (
    !bullet.includes('Python 0.1.0') ||
    !bullet.includes('Rust 0.1.1') ||
    !/\brefuse/.test(bullet) ||
    !/repository's code reads/.test(bullet)
  ) {
    problems.push(
      "docs/compatibility.md: the media bullet does not say that Python 0.1.0 and Rust 0.1.1 refuse a media record and that the repository's code reads it",
    )
  }
  return problems
}

/** The READMEs FR-PMD22 reads: each core's and each provider's, by path. */
const CORE_READMES = { 'python/core/README.md': 'python', 'rust/core/README.md': 'rust' } as const
const PROVIDER_READMES = ['python/provider-http/README.md', 'rust/provider-http/README.md']

/**
 * The problems of the port READMEs under FR-PMD22: a core README without an "Images and files"
 * section, or whose section has no block that runs (`python runnable` in Python, `rust` in Rust,
 * a doctest), or whose block sends no PDF by URL, returns no tool content or shows no refused
 * `http:` URL; a provider README without the section, or whose section does not state the Chat
 * Completions refusal (`mapping_unsupported`), its `prepare_model` remedy, that the provider's
 * server fetches a URL, or that the URL persists.
 */
function readmeProblems(readmes: Readonly<Record<string, string>>): string[] {
  const problems: string[] = []
  const media = (path: string) => {
    const text = section(readmes[path] ?? '', 'Images and files')
    if (text === '') problems.push(`${path}: no "Images and files" section`)
    return text
  }
  for (const [path, language] of Object.entries(CORE_READMES)) {
    const text = media(path)
    if (text === '') continue
    const fence = language === 'python' ? '```python runnable' : '```rust'
    const block = new RegExp(`^${fence}\\n([\\s\\S]*?)^\`\`\`$`, 'm').exec(text)?.[1]
    if (block === undefined) {
      problems.push(`${path}: the "Images and files" section has no runnable block`)
      continue
    }
    if (!/application\/pdf/.test(block) || !/https:\/\/\S+\.pdf/.test(block)) {
      problems.push(`${path}: its runnable block sends no PDF by URL`)
    }
    if (!/\btool_content\(/.test(block)) {
      problems.push(`${path}: its runnable block returns no tool content`)
    }
    if (!/"http:\/\//.test(block) || !/must be an absolute https: URL/.test(block)) {
      problems.push(`${path}: its runnable block shows no refused http: URL`)
    }
  }
  for (const path of PROVIDER_READMES) {
    const text = media(path)
    if (text === '') continue
    if (!/Chat Completions/.test(text) || !/mapping_unsupported/.test(text)) {
      problems.push(`${path}: does not state the Chat Completions refusal (mapping_unsupported)`)
    }
    if (!/prepare_model/.test(text)) {
      problems.push(`${path}: does not state the prepare_model remedy`)
    }
    if (!/provider's server fetches/.test(text)) {
      problems.push(`${path}: does not say that the provider's server fetches a URL`)
    }
    if (!/persist/.test(text)) problems.push(`${path}: does not say that a URL persists`)
  }
  return problems
}

const decisions = read('docs/context/decisions.md')
const plan = read('docs/context/plan.md')
const m21 = () => parseMilestones(plan, 21).find((milestone) => milestone.name === 'M21')
const base = JSON.parse(read(BASE)) as Base
const corpusBase = Object.fromEntries(
  Object.entries((JSON.parse(read(M20_BASE)) as { files: Record<string, string> }).files).filter(
    ([path]) => path.startsWith('conformance/corpus/'),
  ),
)
const hashOf = (id: string) => {
  const file = referenceFile(REPOSITORY, id)
  return existsSync(file) ? sha256(readFileSync(file)) : null
}
const readTest = (path: string) => (path !== '' && exists(path) ? read(path) : null)

describe('M21 evidence', () => {
  it('FR-PMD0: given the tree at each M21 commit, conformance/unpinned.json and the decisions rows, when m21-evidence runs, then the window holds M20’s 67 files and M21 entries only, each an M21 task under "Maintainer: M21 approved" on a file of ADR 0026 §7’s list, an M20-listed file changed again cites its M21 task; while M21 is not done the corpus of M20’s base is unchanged and the lock files equal M21’s base; once the pin has moved the window holds no M20 or M21 entry (a later milestone’s under a Maintainer: row), the record holds every M20 and M21 reference test file and every port manifest declares the pin', async () => {
    expect(base.commit).toBe('b9faf5f1')
    expect(Object.keys(base.window).length).toBe(67)
    expect(Object.values(base.window).flat().length).toBe(89)
    expect(hasRow(decisions, ROW_DATE, `${APPROVED}.`)).toBe(true)
    const pin = readPin(REPOSITORY)
    const moved = pin !== M20_PIN
    const window = readWindow(REPOSITORY)
    const status = m21()?.status ?? ''
    expect(await checkReference(REPOSITORY)).toEqual([])
    expect(windowProblems(window, decisions, moved)).toEqual([])
    if (moved) {
      const recorded = new Set(Object.keys(readPinRecord(REPOSITORY, pin).files))
      expect(movedProblems({ pin, recorded, manifests: manifests() }, base.window)).toEqual([])
    } else {
      expect(DONE.test(status), 'M21 is done, so the pin has moved').toBe(false)
      expect(m20Problems(window, base.window)).toEqual([])
      expect(againProblems(window, base.files, hashOf)).toEqual([])
    }
    if (!DONE.test(status)) {
      expect(frozenProblems(corpusBase, base.locks, currentFiles())).toEqual([])
    }

    // Planted windows before the move: an M21 entry under the row passes; one under an agent's
    // row, one on a file outside the list, an M22 entry and an M19 entry fail.
    const t1 = { task: 'M21 T1 (lugos-8op.2)', date: ROW_DATE, decision: APPROVED }
    expect(
      windowProblems(
        {
          ...base.window,
          'scripts/test/size-rust.test.ts': [t1],
          'packages/ag-ui/src/domain/mapping.ts': [{ ...t1, task: 'M21 T11' }],
        },
        decisions,
        false,
      ),
    ).toEqual([])
    const agent = '(agent) M21 T1 (`lugos-8op.2`)'
    expect(
      windowProblems(
        {
          'scripts/test/size-rust.test.ts': [{ ...t1, decision: agent }],
          'scripts/test/pin-window.test.ts': [t1],
          'packages/core/src/x.ts': [
            { ...t1, task: 'M22 T1' },
            { ...t1, task: 'M19 T3' },
          ],
        },
        decisions,
        false,
      ),
    ).toEqual([
      `scripts/test/size-rust.test.ts: M21 T1 (lugos-8op.2) cites decisions, 10 Dec, "${agent}", not "${APPROVED}"`,
      'scripts/test/pin-window.test.ts: outside the files ADR 0026 §7 lets M21 change',
      'packages/core/src/x.ts: changed by M22 T1, not an M21 task',
      'packages/core/src/x.ts: changed by M19 T3, not an M21 task',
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
      `${outsideId}: changed by lugos-x.1, not an M21 task`,
      'packages/core/src/x.ts: changed by lugos-x.1, not an M21 task',
    ])

    // Planted: an M20 entry dropped, one added; an M20-listed file changed with and without an
    // M21 entry.
    const [first = '', second = ''] = Object.keys(base.window)
    const { [first]: _dropped, ...rest } = base.window
    expect(
      m20Problems({ ...rest, 'packages/core/src/x.ts': [{ ...t1, task: 'M20 T2' }] }, base.window),
    ).toEqual([
      `${first}: its M20 entries differ from those of M21's base b9faf5f1`,
      "packages/core/src/x.ts: an M20 entry M21's base b9faf5f1 does not hold",
    ])
    const changed = (id: string) => (id === first || id === second ? '0' : (base.files[id] ?? null))
    expect(
      againProblems(
        { ...base.window, [first]: [...(base.window[first] ?? []), t1] },
        base.files,
        changed,
      ),
    ).toEqual([`${second}: changed since M21's base b9faf5f1 without an M21 entry`])

    // Planted frozen files: a corpus file of M20's base changed, a new file in one of its release
    // directories, a lock file changed; a new release directory with a run record passes.
    const record = 'conformance/corpus/python-0.1.0/runs/approval-approved/record.json'
    expect(corpusBase[record]).toBeDefined()
    const current = { ...corpusBase, ...base.locks }
    expect(frozenProblems(corpusBase, base.locks, current)).toEqual([])
    expect(
      frozenProblems(corpusBase, base.locks, {
        ...current,
        'conformance/corpus/python-0.2.0/release.json': '1',
        'conformance/corpus/python-0.2.0/runs/approval-approved/record.json': '2',
      }),
    ).toEqual([])
    expect(
      frozenProblems(corpusBase, base.locks, {
        ...current,
        [record]: '0',
        'conformance/corpus/rust-0.1.1/new.json': '1',
        'rust/Cargo.lock': '2',
      }),
    ).toEqual([
      "conformance/corpus/python-0.1.0/runs/approval-approved/record.json: differs from M20's base b4e3018d",
      "conformance/corpus/rust-0.1.1/new.json: new since M20's base b4e3018d in one of its release directories",
      "rust/Cargo.lock: differs from M21's base b9faf5f1 (no new dependency, NFR-PMD2)",
    ])

    // Planted after the move: an M20 and an M21 entry still listed fail; an M22 entry passes under
    // a maintainer's row and fails under an agent's.
    expect(
      windowProblems({ 'scripts/test/x.test.ts': [{ ...t1, task: 'M22 T1' }] }, decisions, true),
    ).toEqual([])
    expect(
      windowProblems(
        {
          [first]: base.window[first] ?? [],
          'scripts/test/size-rust.test.ts': [t1, { ...t1, task: 'M22 T1', decision: agent }],
        },
        decisions,
        true,
      ),
    ).toEqual([
      `${first}: still lists ${base.window[first]?.[0]?.task} after the pin moved`,
      'scripts/test/size-rust.test.ts: still lists M21 T1 (lugos-8op.2) after the pin moved',
      `scripts/test/size-rust.test.ts: M22 T1 cites "${agent}", not a maintainer's decisions row`,
    ])

    // Planted moves: to an earlier pin, with a record that lacks a test file M21 lists, and with
    // a crate that declares another pin; then a move that passes.
    const tests = [...Object.keys(base.window), ...Object.keys(FILES)].filter((id) =>
      /^packages\/[^/]+\/test\//.test(id),
    )
    const toml = (pin: string) => `[package]\n\n[package.metadata.lugos]\nreference = "${pin}"\n`
    expect(
      movedProblems(
        {
          pin: 'abcdef12',
          recorded: new Set(tests),
          manifests: { 'rust/core/Cargo.toml': toml('abcdef12') },
        },
        base.window,
      ),
    ).toEqual([])
    expect(
      movedProblems(
        {
          pin: 'a912c290',
          recorded: new Set(tests.filter((id) => !id.endsWith('run-finished-result.test.ts'))),
          manifests: { 'rust/core/Cargo.toml': toml(M20_PIN) },
        },
        base.window,
      ),
    ).toEqual([
      `${WINDOW_FILE}: the pin a912c290 is not a commit after 7a6eca59`,
      'packages/ag-ui/test/unit/run-finished-result.test.ts: not in the pin record of a912c290',
      `rust/core/Cargo.toml: follows reference ${M20_PIN}, but conformance/pin.json names a912c290`,
    ])
  })

  it('FR-PMD15: given the parity maps after the move, when check-parity and m21-evidence read them, then each map has a row for every M20 and M21 reference test file, every strict entry of those files is ported or a divergence with its row, a ts-only gap only for the browser’s opaque redirect, no gap is pending, each package those files touch keeps at least 90 % of its counted usage entries ported, and each map’s total equals the spec suite’s', () => {
    const tests = [...new Set([...Object.keys(base.window), ...Object.keys(FILES)])]
      .filter((id) => /^packages\/[^/]+\/test\/.+\.test\.ts$/.test(id))
      .sort()
    // The 23 reference test files M20 added or amended, and M21's new ag-ui test.
    expect(tests.length).toBe(24)
    if (readPin(REPOSITORY) !== M20_PIN) {
      const suite = (JSON.parse(read('conformance/spec-suite.json')) as { files: SuiteFile[] })
        .files
      for (const id of tests) {
        expect(
          suite.some((file) => file.path === id),
          `${id} is in the spec suite`,
        ).toBe(true)
      }
      const divergences = [...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \|/gm)].map(
        (match) => match[1] ?? '',
      )
      const maps = {
        python: read('conformance/parity/python.md'),
        rust: read('conformance/parity/rust.md'),
      }
      const m22 =
        parseMilestones(plan, 22).find((milestone) => milestone.name === 'M22')?.status ?? null
      const m23 =
        parseMilestones(plan, 23).find((milestone) => milestone.name === 'M23')?.status ?? null
      expect(parityProblems({ suite, maps, tests, divergences, m22, m23 })).toEqual([])
    }

    // Planted: a suite of five files, four of them M20's or M21's; maps that pass, then maps with a
    // missing row, a pending gap, a strict ts-only gap, a divergence naming no row, a usage share
    // under 90 % and a total that differs from the suite's.
    const [opaque] = TS_ONLY_ALLOWED
    const redirects = opaque?.file ?? ''
    const usage = Array.from({ length: 10 }, (_, index) => `u${index}`)
    const plain = (title: string) => ({ kind: 'plain', title })
    const suite: SuiteFile[] = [
      { path: 'packages/ag-ui/test/unit/r.test.ts', entries: [plain('G')] },
      { path: 'packages/core/test/acceptance/a.test.ts', entries: [plain('A1'), plain('A2')] },
      { path: 'packages/core/test/unit/old.test.ts', entries: [plain('O')] },
      { path: 'packages/core/test/usage/u.test.ts', entries: usage.map(plain) },
      { path: redirects, entries: [plain(opaque?.title ?? ''), plain('R')] },
    ]
    const planted = suite.map(({ path }) => path).filter((path) => !path.endsWith('old.test.ts'))
    const header = '| Reference file | Ported | Gaps |\n|---|---|---|'
    const gap = (title: string, reason: string) => `${JSON.stringify(title)}: ${reason}`
    const python = [
      header,
      '| `packages/ag-ui/test/unit/r.test.ts` | 1 / 1 | — |',
      '| `packages/core/test/acceptance/a.test.ts` | 2 / 2 | — |',
      '| `packages/core/test/unit/old.test.ts` | 1 / 1 | — |',
      '| `packages/core/test/usage/u.test.ts` | 9 / 10 | "u9": ts-only: no such runtime |',
      `| \`${redirects}\` | 1 / 2 | ${gap(opaque?.title ?? '', 'divergence D-53')} |`,
      '',
    ].join('\n')
    const rust = [
      header,
      '| `packages/core/test/acceptance/a.test.ts` | 2 / 2 | — |',
      '| `packages/core/test/unit/old.test.ts` | 1 / 1 | — |',
      '| `packages/core/test/usage/u.test.ts` | 10 / 10 | — |',
      `| \`${redirects}\` | 1 / 2 | ${gap(opaque?.title ?? '', 'ts-only: no opaque redirect outside a browser')} |`,
      '| `packages/ag-ui/test/unit/r.test.ts` | 1 / 1 | — |',
      '',
    ].join('\n')
    const tree = { suite, maps: { python, rust }, tests: planted, divergences: ['D-53'] }
    expect(parityProblems(tree)).toEqual([])
    const map = (language: 'python' | 'rust') => `conformance/parity/${language}.md`
    // FR-RPP1: a Rust wave-4 row pending M22's task passes while M22 is neither in exit nor done,
    // and fails then; nothing else is skipped (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec,
    // "Maintainer: M22 approved").
    const mcp = 'packages/mcp/test/unit/m.test.ts'
    const rustWave4 = {
      ...tree,
      suite: [...suite, { path: mcp, entries: [plain('M')] }],
      maps: {
        python: python.replace(
          '| `packages/core/',
          `| \`${mcp}\` | 1 / 1 | — |\n| \`packages/core/`,
        ),
        rust: rust.replace(
          '| `packages/ag-ui/',
          `| \`${mcp}\` | 0 / 1 | ${gap('M', 'pending T4')} |\n| \`packages/ag-ui/`,
        ),
      },
    }
    expect(parityProblems({ ...rustWave4, m22: 'approved (2026-12-11)' })).toEqual([])
    expect(parityProblems({ ...rustWave4, m22: 'in exit (2026-12-30)' })).toEqual([
      `${map('rust')}:7: ${mcp}: "M" is pending`,
    ])
    // FR-PLG0: the same for a Rust wave-5 row and M23 (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved").
    const rustWave5 = {
      ...tree,
      maps: {
        python,
        rust: rust.replace(
          'r.test.ts` | 1 / 1 | — |',
          `r.test.ts\` | 0 / 1 | ${gap('G', 'pending T4')} |`,
        ),
      },
    }
    expect(parityProblems({ ...rustWave5, m23: 'in progress (2026-12-12)' })).toEqual([])
    expect(parityProblems({ ...rustWave5, m23: 'in exit (2026-12-30)' })).toContain(
      `${map('rust')}:7: packages/ag-ui/test/unit/r.test.ts: "G" is pending`,
    )
    const failing = {
      python: [
        header,
        '| `packages/ag-ui/test/unit/r.test.ts` | 1 / 1 | — |',
        '| `packages/core/test/unit/old.test.ts` | 1 / 1 | — |',
        '| `packages/core/test/usage/u.test.ts` | 8 / 10 | "u8": pending T14<br>"u9": ts-only: no such runtime |',
        `| \`${redirects}\` | 1 / 2 | ${gap(opaque?.title ?? '', 'divergence D-99')} |`,
        '',
      ].join('\n'),
      rust: [
        header,
        `| \`packages/core/test/acceptance/a.test.ts\` | 1 / 2 | ${gap('A2', 'ts-only: a type refuses it')} |`,
        `| \`packages/core/test/unit/old.test.ts\` | 0 / 1 | ${gap('O', 'pending T9')} |`,
        '| `packages/core/test/usage/u.test.ts` | 10 / 10 | — |',
        `| \`${redirects}\` | 0 / 2 | ${gap(opaque?.title ?? '', 'ts-only: no opaque redirect outside a browser')}<br>${gap('R', 'ts-only: no such runtime')} |`,
        '| `packages/ag-ui/test/unit/r.test.ts` | 1 / 1 | — |',
        '',
      ].join('\n'),
    }
    expect(parityProblems({ ...tree, maps: failing })).toEqual([
      `${map('python')}:5: packages/core/test/usage/u.test.ts: "u8" is pending`,
      `${map('python')}:5: packages/core/test/usage/u.test.ts: "u8" is a usage entry neither ported, ts-only nor a divergence`,
      `${map('python')}:6: ${redirects}: D-99 names no row of conformance/divergences.md`,
      `${map('python')}: packages/core/test/acceptance/a.test.ts: missing row`,
      `${map('python')}: core: 8 of 9 counted usage entries ported, under 90 %`,
      `${map('python')}: 14 entries in its rows, the spec suite lists 16`,
      `${map('rust')}:3: packages/core/test/acceptance/a.test.ts: "A2" is a strict entry neither ported nor a divergence`,
      `${map('rust')}:4: packages/core/test/unit/old.test.ts: "O" is pending`,
      `${map('rust')}:6: ${redirects}: "R" is a strict entry neither ported nor a divergence`,
    ])
  })

  it('FR-PMD16: given the tree at each M21 commit, when the size report measures it, then Python core stays within 3,550, Rust core within 4,230, Rust context within 460, every other port package within its tripwire and every TypeScript package within its target, and the targets and tripwires equal ADR 0026 §11’s', async () => {
    // Both languages allow a later milestone's keys: Rust M22's mcp and a2a, Python M23's fastapi
    // (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    expect(SIZE_TARGETS_PY).toMatchObject(TARGETS.python)
    expect(SIZE_TARGETS_RS).toMatchObject(TARGETS.rust)
    for (const [language, tripwires] of [
      ['python', SIZE_TRIPWIRES_PY],
      ['rust', SIZE_TRIPWIRES_RS],
    ] as const) {
      for (const [name, tripwire] of Object.entries(tripwires)) {
        if (TRIPWIRES[language][name] === undefined) continue
        expect(tripwire, `${language} ${name}`).toBe(TRIPWIRES[language][name])
      }
    }
    // The waves 1 and 2 keep their tripwires in the doc comments, which state the new ones.
    const source = read('scripts/lib/size-languages.ts')
    for (const text of ['core 3,550', 'core 4,230', 'context 460']) expect(source).toContain(text)
    const ports = [
      ...(await measurePython(REPOSITORY, SIZE_TARGETS_PY)),
      ...(await measureRust(REPOSITORY, SIZE_TARGETS_RS)),
    ]
    const typescript = await measureWorkspace(REPOSITORY, SIZE_TARGETS)
    expect(sizeProblems(ports, typescript)).toEqual([])

    // Planted: Python core past 3,550, Rust context past 460, a crate with no tripwire, a
    // TypeScript package above its target; Rust core at 4,230 passes; lugos-mcp past the 1,450 of
    // SIZE_TRIPWIRES_RS and lugos-fastapi past the 200 of SIZE_TRIPWIRES_PY fail (amended in M22 T1, ADR 0027 §7 and §8; decisions, 11 Dec, "Maintainer: M22 approved").
    const port = (language: 'python' | 'rust', directory: string, lines: number): LanguageSize => ({
      language,
      name: directory,
      directory,
      lines,
      target: null,
    })
    expect(
      sizeProblems(
        [
          port('python', 'core', 3551),
          port('rust', 'core', 4230),
          port('rust', 'context', 461),
          port('rust', 'mcp', 1451),
          port('python', 'fastapi', 201),
          port('python', 'lpi', 10),
          port('rust', 'lpi', 10),
        ],
        [{ directory: 'ag-ui', lines: 601, target: 600 }],
      ),
    ).toEqual([
      'python/core: 3551 non-test lines, above its M21 tripwire of 3550 (ADR 0009: the task stops and reports)',
      'rust/context: 461 non-test lines, above its M21 tripwire of 460 (ADR 0009: the task stops and reports)',
      'rust/mcp: 1451 non-test lines, above its M21 tripwire of 1450 (ADR 0009: the task stops and reports)',
      'python/fastapi: 201 non-test lines, above its M21 tripwire of 200 (ADR 0009: the task stops and reports)',
      'python/lpi: no M21 tripwire',
      'rust/lpi: no M21 tripwire',
      'packages/ag-ui: 601 non-test lines, above its target of 600',
    ])
  })

  it('FR-PMD17: given the new public names of both ports (the part types, RunInput, tool_content, is_tool_content, MEDIA_TOKENS, media_tokens in the budget and in compaction, the content kind, the attached outcome, mapping_unsupported, request_byte_length’s option), when check-usage and the API snapshots are read, then each exported name is used by a usage test, an exclusion not counting, and at exit every name is exported, used and named in its snapshot; planted unused names fail naming them', () => {
    const python = checkPythonUsage(REPOSITORY).rows.map((row) => ({
      name: row.package,
      exported: [...row.used, ...row.excluded.map(({ name }) => name), ...row.missing],
      used: row.used,
    }))
    const rust = checkRustUsage(REPOSITORY).coverage.map((row) => ({
      name: row.crate,
      exported: [...row.used, ...row.excluded.map(({ name }) => name), ...row.missing],
      used: row.used,
    }))
    const real: UsageTree = { python, rust, usage: usageText, api: read }
    expect(usageProblems(real, IN_EXIT.test(m21()?.status ?? ''))).toEqual([])

    // Planted: Python's tool_content only excluded, Rust's RunInput unused, every other new name
    // used; at exit, Python's MEDIA_TOKENS not exported, a member no usage test shows and one its
    // snapshot does not name.
    const all = (language: 'python' | 'rust', name: string, unused: string, missing = '') => {
      const names = (NEW_EXPORTS[language][name] ?? []).filter((each) => each !== missing)
      return { name, exported: names, used: names.filter((each) => each !== unused) }
    }
    const planted: UsageTree = {
      python: [all('python', 'python/core', 'tool_content', 'MEDIA_TOKENS')],
      rust: [all('rust', 'lugos-core', 'RunInput')],
      usage: (folder) =>
        folder === 'python/context'
          ? 'compaction(trigger=t)'
          : [
              'kind == "content"',
              '"attached"',
              '"mapping_unsupported"',
              'Budget(media_tokens=0)',
              'request_byte_length(request, media_tokens=0)',
              'ToolResultKind::Content SettledOutcome::Attached ProviderErrorCode::MappingUnsupported',
              'media_tokens request_byte_length_with(',
            ].join('\n'),
      api: (path) =>
        path === 'python/api/provider-http.pyi'
          ? ''
          : [
              'ToolResultKind: TypeAlias = Literal["value", "content"]',
              '"attached" "mapping_unsupported" media_tokens: int',
              'def compaction(*, media_tokens: int = ...)',
              'def request_byte_length(request, *, media_tokens: int = ...)',
              'pub field lugos_core::Budget::media_tokens: u64',
              'pub fn lugos_core::request_byte_length_with(request: &ModelRequest, media_tokens: u64) -> u64',
            ].join('\n'),
    }
    expect(usageProblems(planted, false)).toEqual([
      'python/core: tool_content is used by no usage test',
      'lugos-core: RunInput is used by no usage test',
    ])
    expect(usageProblems(planted, true)).toEqual([
      'python/core: MEDIA_TOKENS is not exported',
      'python/core: tool_content is used by no usage test',
      'lugos-core: RunInput is used by no usage test',
      'Python: mapping_unsupported: python/api/provider-http.pyi does not name it',
      'Python: compaction’s media_tokens: no usage test of python/context shows it (/compaction\\([\\s\\S]*?\\bmedia_tokens=/)',
    ])
  })

  it('FR-PMD18: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M21 in one of its languages, a test that exists and carries its ID, the commit it started from and its first failing assertion, and at exit every criterion has a row in each of its languages', () => {
    expect(exists(RECORD)).toBe(true)
    const ids = m21()?.ids ?? []
    expect(Object.keys(LANGUAGES)).toEqual(ids)
    const record = read(RECORD)
    expect(recordRows(record).length).toBeGreaterThan(0)
    expect(recordProblems(record, readTest, IN_EXIT.test(m21()?.status ?? ''))).toEqual([])

    const planted = [
      '| Criterion | Language | First test | What was missing | Base | First failing assertion |',
      '|---|---|---|---|---|---|',
      '| FR-PMD0 | gates | `scripts/test/m21-evidence.test.ts` | x | `b9faf5f1` | y |',
      '| FR-PMD1 | gates | `scripts/test/no-such.test.ts` | x | `b9faf5f1` | y |',
      '| FR-PMD16 | gates | `scripts/test/m20-evidence.test.ts` | x | `b9faf5f1` | y |',
      '| FR-PMD2 | gates | `scripts/test/m21-evidence.test.ts` | x | `b9faf5f1` | y |',
      '| FR-PMD99 | gates | `scripts/test/m21-evidence.test.ts` | x | `b9faf5f1` | y |',
      '| FR-PMD18 | gates | `scripts/test/m21-evidence.test.ts` | x | `HEAD` |  |',
      '',
      'A paragraph ends the table; a row after it without a header is not read.',
      '',
      '| FR-PMD3 | python | `no/such/test.py` | x | `b9faf5f1` | y |',
      '',
    ].join('\n')
    const problems = recordProblems(planted, readTest, true)
    expect(problems.slice(0, 8)).toEqual([
      `${RECORD}:4: FR-PMD1 (gates): scripts/test/no-such.test.ts does not exist`,
      `${RECORD}:5: FR-PMD16 (gates): scripts/test/m20-evidence.test.ts lacks FR-PMD16`,
      `${RECORD}:6: FR-PMD2 (gates): not a language it names`,
      `${RECORD}:6: FR-PMD2 (gates): scripts/test/m21-evidence.test.ts lacks FR-PMD2`,
      `${RECORD}:7: FR-PMD99 (gates): not a criterion of M21`,
      `${RECORD}:7: FR-PMD99 (gates): scripts/test/m21-evidence.test.ts lacks FR-PMD99`,
      `${RECORD}:8: FR-PMD18 (gates): base \`HEAD\` is not a commit`,
      `${RECORD}:8: FR-PMD18 (gates): no first failing assertion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-PMD3 (python)`)
    expect(problems).toContain(`${RECORD}: no row for FR-PMD20 (rust)`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-PMD0 (gates)`)
    expect(recordProblems(planted, readTest, false)).toEqual(problems.slice(0, 8))
  })

  it('FR-PMD21: given python/README.md, python/AGENTS.md and docs/compatibility.md, when m21-evidence reads them, then the README’s status and install sections say that 0.1.0 is on PyPI and the wave-4 packages are not, with no "not published" or "TBD", python/AGENTS.md no longer says that nothing is published, and the matrix’s media bullet says that Python 0.1.0 and Rust 0.1.1 refuse a record with media and that the repository’s code reads it; checked on the tree at exit', () => {
    const documents: Documents = {
      readme: read('python/README.md'),
      agents: read('python/AGENTS.md'),
      matrix: read('docs/compatibility.md'),
    }
    if (IN_EXIT.test(m21()?.status ?? '')) expect(documentProblems(documents)).toEqual([])

    // Planted: the documents as M21's base has them fail; the texts T3 and T13 are to write pass.
    const before: Documents = {
      readme: [
        '# lugos in Python',
        '',
        '> **Status: pre-alpha, not published.** Milestones M15 (waves 1 and 2), M18 (wave 3) and M19 (wave 4).',
        '',
        '## Install',
        '',
        'Not published yet; the distribution names (`lugos-core`, …, version 0.1.0) are working names, TBD.',
        '',
        '## Example',
        '',
      ].join('\n'),
      agents:
        '- Distribution names and versions (`lugos-core` 0.1.0, …) are working names; nothing is published or reserved.\n',
      matrix:
        '- **Images, files and tool content:** the Python and Rust releases above refuse a run record that holds an image part, a file part or tool content, without resuming it, until their port wave.\n',
    }
    expect(documentProblems(before)).toEqual([
      'python/README.md: the status line does not say that 0.1.0 is on PyPI',
      'python/README.md: the status line says "not published" or "TBD"',
      'python/README.md: the install section does not say that 0.1.0 is on PyPI',
      'python/README.md: the install section says "not published" or "TBD"',
      'python/README.md: the status line does not say the wave-4 packages are not on PyPI',
      'python/AGENTS.md: says that nothing is published',
      "docs/compatibility.md: the media bullet does not say that Python 0.1.0 and Rust 0.1.1 refuse a media record and that the repository's code reads it",
    ])
    const after: Documents = {
      readme: [
        '# lugos in Python',
        '',
        '> **Status: pre-alpha.** Version 0.1.0 is on PyPI; the wave-4 packages are not published yet.',
        '',
        '## Install',
        '',
        'Each package is on PyPI as `lugos-<name>`, version 0.1.0.',
        '',
        '## Example',
        '',
      ].join('\n'),
      agents: '- The eleven wave 1 to 3 distributions are published on PyPI as `lugos-<name>`.\n',
      matrix:
        "- **Images, files and tool content:** Python 0.1.0 and Rust 0.1.1 refuse a run record that holds an image part, a file part or tool content; the repository's code reads it.\n",
    }
    expect(documentProblems(after)).toEqual([])
  })

  it('FR-PMD22: given the READMEs of python/core, python/provider-http, rust/core and rust/provider-http, when m21-evidence reads them, then each core README has an "Images and files" section whose runnable block (python runnable, a Rust doctest) sends a PDF by URL, has a tool return tool content and shows a refused http: URL, and each provider README states the Chat Completions refusal and its prepare_model remedy, that the provider’s server fetches a URL, and that the URL persists; the blocks themselves run in py-test and rs-check', () => {
    const paths = [...Object.keys(CORE_READMES), ...PROVIDER_READMES]
    expect(readmeProblems(Object.fromEntries(paths.map((path) => [path, read(path)])))).toEqual([])

    // Planted: no section; a section with a block that does not run; one whose block shows none
    // of the three; a provider section that states none of the four.
    const fence = '```'
    const planted = {
      'python/core/README.md': '# lugos-core\n\n## Example\n\ntext\n',
      'rust/core/README.md': `# lugos-core\n\n## Images and files\n\n${fence}rust,ignore\nlet x = 1;\n${fence}\n`,
      'python/provider-http/README.md':
        '# lugos-provider-http\n\n## Images and files\n\nParts map.\n',
      'rust/provider-http/README.md': '# lugos-provider-http\n\n## API surface\n',
    }
    expect(readmeProblems(planted)).toEqual([
      'python/core/README.md: no "Images and files" section',
      'rust/core/README.md: the "Images and files" section has no runnable block',
      'python/provider-http/README.md: does not state the Chat Completions refusal (mapping_unsupported)',
      'python/provider-http/README.md: does not state the prepare_model remedy',
      "python/provider-http/README.md: does not say that the provider's server fetches a URL",
      'python/provider-http/README.md: does not say that a URL persists',
      'rust/provider-http/README.md: no "Images and files" section',
    ])
    const empty = `## Images and files\n\n${fence}python runnable\nprint("hi")\n${fence}\n`
    expect(readmeProblems({ ...planted, 'python/core/README.md': empty })).toContain(
      'python/core/README.md: its runnable block sends no PDF by URL',
    )
    expect(readmeProblems({ ...planted, 'python/core/README.md': empty })).toEqual(
      expect.arrayContaining([
        'python/core/README.md: its runnable block returns no tool content',
        'python/core/README.md: its runnable block shows no refused http: URL',
      ]),
    )
  })
})
