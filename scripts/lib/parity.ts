// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The parity check (ADR 0018, section 4): each language's parity map has one row per reference
// test file of the waves and one per package outside them (M15's waves 1 and 2, M18's wave 3, ADR
// 0021 §2, M19's wave 4 in Python, ADR 0024 §5, M22's in Rust, `mcp` and `a2a`, ADR 0027 §7, and
// M23's wave 5 in Rust, `ag-ui` and `elysia`, ADR 0029 §6); its counts are the entries that the
// language's tests carry, read from the `Ports:` line of each test module and the title of each
// test; every entry not ported has exactly one gap with a reason from a closed set, and a guarded
// entry has none.
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { parseMilestones } from './criteria.ts'

/** A spec-suite entry as the parity check reads it: its kind and the text a port carries. */
export type SuiteEntry = {
  readonly kind: string
  readonly title?: string
  readonly source?: string
}
export type SuiteFile = { readonly path: string; readonly entries: readonly SuiteEntry[] }
export type GuardedEntry = { readonly file: string; readonly title: string }

/** The packages a language implements in M15, and the rest, each with one `out-of-scope` row. */
export const WAVE_1 = ['core', 'testing', 'provider-http', 'tools']
export const WAVE_2 = ['hitl', 'rag', 'evals', 'otel']
/** The packages M18 adds (ADR 0021 §1 and §2); their pending gaps are read against M18's status. */
export const WAVE_3 = ['context', 'models', 'governance']
/**
 * The packages M19 adds in Python (ADR 0024 §1 and §5), `elysia`'s entries ported by
 * `python/ag-ui/tests`; their pending gaps are read against M19's status. Rust ports `mcp` and
 * `a2a` in M22 (`RUST_WAVE_4`) and keeps one `out-of-scope` row for each other package.
 */
export const WAVE_4: readonly string[] = ['a2ui', 'ag-ui', 'elysia', 'mcp', 'a2a']
/**
 * The packages M22 adds in Rust (ADR 0027 §1 and §7), Rust's wave 4; their pending gaps are read
 * against M22's status.
 */
export const RUST_WAVE_4: readonly string[] = ['mcp', 'a2a']
/**
 * The reference packages M23 ports to Rust (ADR 0029 §1 and §6), Rust's wave 5, `elysia`'s entries by
 * `lugos-ag-ui` and `lugos-axum`; their pending gaps are read against M23's status. `a2ui` keeps its
 * `out-of-scope` row in Rust.
 */
export const RUST_WAVE_5: readonly string[] = ['ag-ui', 'elysia']
/**
 * The package directories M23 adds in each language (ADR 0029 §1). `fastapi` and `axum` port no
 * reference package of their own: they are the equivalents of the Elysia plugin.
 */
export const WAVE_5: Readonly<Record<'python' | 'rust', readonly string[]>> = {
  python: ['fastapi'],
  rust: ['ag-ui', 'axum'],
}
/** The packages each language's map holds row by row, one row per reference test file. */
const IN_SCOPE: Readonly<Record<'python' | 'rust', ReadonlySet<string>>> = {
  python: new Set([...WAVE_1, ...WAVE_2, ...WAVE_3, ...WAVE_4]),
  rust: new Set([...WAVE_1, ...WAVE_2, ...WAVE_3, ...RUST_WAVE_4, ...RUST_WAVE_5]),
}

/**
 * The wave-4 packages whose directory exists under `root/python`, in `WAVE_4`'s order: the wave-4
 * literal the pinned gate tests add beside the earlier ones while M19 adds packages one by one (ADR
 * 0024 §5). `elysia` never has one: `python/ag-ui` ports its entries.
 */
export const presentWave4 = (root: string): string[] =>
  WAVE_4.filter((name) => existsSync(join(root, 'python', name)))

/**
 * The Rust wave-4 crates whose directory exists under `root/rust`, in `RUST_WAVE_4`'s order: the
 * wave-4 literal the pinned Rust gate tests add beside the earlier ones while M22 adds the crates
 * one by one (ADR 0027 §7).
 */
export const presentRustWave4 = (root: string): string[] =>
  RUST_WAVE_4.filter((name) => existsSync(join(root, 'rust', name)))

/**
 * The wave-5 packages of `language` whose directory exists under `root/<language>`, in `WAVE_5`'s
 * order: the wave-5 literal the pinned gate tests add beside the earlier ones while M23 adds the
 * packages one by one (ADR 0029 §9).
 */
export const presentWave5 = (root: string, language: 'python' | 'rust'): string[] =>
  WAVE_5[language].filter((name) => existsSync(join(root, language, name)))

/**
 * The wave of a reference test file for `language`: `waveOf`'s, 4 for a wave-4 file of the
 * language, `WAVE_4` in Python (ADR 0024 §5) and `RUST_WAVE_4` in Rust (ADR 0027 §7), and 5 for
 * one of `RUST_WAVE_5` in Rust (ADR 0029 §6).
 */
export function languageWaveOf(
  path: string,
  language: 'python' | 'rust',
): 1 | 2 | 3 | 4 | 5 | null {
  const wave = waveOf(path)
  if (wave !== null) return wave
  const wave4 = language === 'python' ? WAVE_4 : RUST_WAVE_4
  const name = path.split('/')[1] ?? ''
  if (wave4.includes(name)) return 4
  return language === 'rust' && RUST_WAVE_5.includes(name) ? 5 : null
}

/**
 * The wave-3 packages whose directory exists under `root/<language>`, in `WAVE_3`'s order: the
 * wave-3 literal the pinned gate tests add beside M15's while M18 adds packages one by one (ADR
 * 0021 §2).
 */
export const presentWave3 = (root: string, language: 'python' | 'rust'): string[] =>
  WAVE_3.filter((name) => existsSync(join(root, language, name)))

/** The statuses `waveStatuses` reads from the plan. */
export type WaveStatuses = {
  m15: string | null
  m18: string | null
  m19: string | null
  m22: string | null
}

/**
 * The statuses each wave's pending gaps are read against, from the plan: M15's for waves 1 and
 * 2, M18's for wave 3 (ADR 0021 §2), M19's for Python's wave 4 (ADR 0024 §5), M22's for Rust's
 * (ADR 0027 §7).
 */
export function waveStatuses(plan: string): WaveStatuses {
  const milestones = parseMilestones(plan, 15)
  const status = (name: string) => milestones.find((item) => item.name === name)?.status ?? null
  return { m15: status('M15'), m18: status('M18'), m19: status('M19'), m22: status('M22') }
}

/** The status wave 5's pending gaps are read against: M23's (ADR 0029 §6). */
export const wave5Status = (plan: string): string | null =>
  parseMilestones(plan, 23).find((item) => item.name === 'M23')?.status ?? null

/** The status a language's wave-4 rows are read against: M19's in Python, M22's in Rust. */
export const languageWave4Status = (
  statuses: Pick<WaveStatuses, 'm19' | 'm22'>,
  language: 'python' | 'rust',
): string | null => (language === 'rust' ? statuses.m22 : statuses.m19)

/** The text a port of an entry carries: the title, or a dynamic site's source text. */
export const entryText = (entry: SuiteEntry): string => entry.title ?? entry.source ?? ''

export type Gap = { readonly title: string; readonly reason: string }
export type ParityRow = {
  readonly line: number
  readonly file: string
  readonly wave: string | null
  readonly ported: number
  readonly total: number
  readonly gaps: readonly Gap[]
}

/** Writes a gap as the map holds it: the title as a JSON string, a colon and the reason. */
export const formatGap = ({ title, reason }: Gap): string => `${JSON.stringify(title)}: ${reason}`

/** Escapes a table cell: a `|` would end it. */
const escapeCell = (text: string) => text.replaceAll('|', '\\|')

/** One row of a parity map. */
export function formatRow(row: Omit<ParityRow, 'line'>): string {
  const file = `\`${row.file}\`${row.wave === null ? '' : ` ${row.wave}`}`
  const gaps = row.gaps.length === 0 ? '—' : row.gaps.map(formatGap).join('<br>')
  return `| ${file} | ${row.ported} / ${row.total} | ${escapeCell(gaps)} |`
}

/** Splits a table line on its unescaped `|`, unescaping each cell. */
function cells(line: string): string[] {
  const parts: string[] = []
  let current = ''
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '\\' && line[index + 1] === '|') {
      current += '|'
      index += 1
    } else if (char === '|') {
      parts.push(current)
      current = ''
    } else current += char
  }
  parts.push(current)
  return parts.slice(1, -1).map((cell) => cell.trim())
}

/** Reads the gaps of a cell; a malformed gap is returned with an empty title. */
function parseGaps(cell: string): Gap[] {
  if (cell === '—' || cell === '') return []
  const gaps: Gap[] = []
  let at = 0
  while (at < cell.length) {
    if (cell[at] !== '"') return [...gaps, { title: '', reason: cell.slice(at) }]
    let end = at + 1
    while (end < cell.length && cell[end] !== '"') end += cell[end] === '\\' ? 2 : 1
    const title: unknown = JSON.parse(cell.slice(at, end + 1))
    const next = cell.indexOf('<br>', end)
    const rest = cell.slice(end + 1, next === -1 ? cell.length : next)
    gaps.push({ title: typeof title === 'string' ? title : '', reason: rest.replace(/^:\s*/, '') })
    at = next === -1 ? cell.length : next + 4
  }
  return gaps
}

/** The rows of a parity map's table, with the problems of rows it cannot read. */
export function parseParityMap(text: string): { rows: ParityRow[]; problems: string[] } {
  const rows: ParityRow[] = []
  const problems: string[] = []
  text.split('\n').forEach((line, index) => {
    if (!line.startsWith('| `')) return
    const [file = '', counts = '', gaps = ''] = cells(line)
    const path = /^`([^`]+)`(?:\s+(wave [12]))?$/.exec(file)
    const numbers = /^(\d+) \/ (\d+)$/.exec(counts)
    if (!path?.[1] || !numbers) {
      problems.push(
        `line ${index + 1}: a row must read | \`file\` [wave n] | ported / total | gaps |`,
      )
      return
    }
    rows.push({
      line: index + 1,
      file: path[1],
      wave: path[2] ?? null,
      ported: Number(numbers[1]),
      total: Number(numbers[2]),
      gaps: parseGaps(gaps),
    })
  })
  return { rows, problems }
}

/** A test module of a language implementation: its `Ports:` files, and each test's title. */
export type TestModule = {
  readonly path: string
  /** The reference files it ports; empty for `Ports: none` or no `Ports:` line. */
  readonly ports: readonly string[]
  readonly tests: readonly { readonly name: string; readonly title: string | null }[]
}

const firstParagraph = (lines: readonly string[]): string | null => {
  const paragraph: string[] = []
  for (const line of lines) {
    if (line.trim() === '') {
      if (paragraph.length > 0) break
      continue
    }
    paragraph.push(line.trim())
  }
  return paragraph.length === 0 ? null : paragraph.join(' ')
}

const portsOf = (text: string, marker: RegExp): string[] =>
  [...text.matchAll(marker)]
    .flatMap((match) => (match[1] ?? '').split(','))
    .map((path) => path.trim())
    .filter((path) => path !== '' && path !== 'none')

const PYTHON_ESCAPES: Record<string, string> = { n: '\n', t: '\t', '\\': '\\', '"': '"', "'": "'" }

/** Reads a Python test module: `# Ports:` lines, and each `test_*` method's docstring title. */
export function readPythonModule(path: string, text: string): TestModule {
  const lines = text.split('\n')
  const tests: { name: string; title: string | null }[] = []
  lines.forEach((line, index) => {
    const def = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/.exec(line)
    if (!def?.[1]) return
    let at = index
    while (at < lines.length && !/:\s*(#.*)?$/.test(lines[at] ?? '')) at += 1
    let body = at + 1
    while (body < lines.length && (lines[body] ?? '').trim() === '') body += 1
    const open = /^\s*(r?)("""|''')(.*)$/.exec(lines[body] ?? '')
    if (!open) {
      tests.push({ name: def[1], title: null })
      return
    }
    const [, raw, quote = '"""', first = ''] = open
    const docstring: string[] = []
    let rest = first
    for (let next = body; next < lines.length; next += 1) {
      const end = rest.indexOf(quote)
      if (end !== -1) {
        docstring.push(rest.slice(0, end))
        break
      }
      docstring.push(rest)
      rest = lines[next + 1] ?? ''
    }
    const cooked = raw
      ? docstring
      : docstring.map((part) => part.replace(/\\(.)/g, (m, c: string) => PYTHON_ESCAPES[c] ?? m))
    tests.push({ name: def[1], title: firstParagraph(cooked) })
  })
  return { path, ports: portsOf(text, /^# Ports:(.*)$/gm), tests }
}

/** Reads a Rust test file: `//! Ports:` lines, and each `#[test]` function's first `///` paragraph. */
export function readRustModule(path: string, text: string): TestModule {
  const lines = text.split('\n')
  const tests: { name: string; title: string | null }[] = []
  lines.forEach((line, index) => {
    const fn = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/.exec(line)
    if (!fn?.[1]) return
    const docs: string[] = []
    let isTest = false
    for (let at = index - 1; at >= 0; at -= 1) {
      const above = (lines[at] ?? '').trim()
      if (above.startsWith('///')) docs.unshift(above.replace(/^\/\/\/ ?/, ''))
      else if (above.startsWith('#[')) isTest ||= /^#\[(?:\w+::)*test\b/.test(above)
      else break
    }
    if (isTest) tests.push({ name: fn[1], title: firstParagraph(docs) })
  })
  return { path, ports: portsOf(text, /^\/\/! Ports:(.*)$/gm), tests }
}

async function filesUnder(directory: string, extension: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
}

/** The test modules of a language implementation under `root`: `python/*\/tests`, `rust/*\/tests`. */
export async function readTestModules(root: string, language: string): Promise<TestModule[]> {
  const base = join(root, language)
  const packages = await readdir(base, { withFileTypes: true }).catch(() => [])
  const extension = language === 'python' ? '.py' : '.rs'
  const read = language === 'python' ? readPythonModule : readRustModule
  const modules: TestModule[] = []
  for (const entry of packages.filter((item) => item.isDirectory())) {
    for (const file of await filesUnder(join(base, entry.name, 'tests'), extension)) {
      modules.push(read(relative(root, file), await readFile(file, 'utf8')))
    }
  }
  return modules
}

export type ParityInput = {
  /** The map's path, for the messages. */
  readonly mapPath: string
  readonly map: string
  readonly suite: readonly SuiteFile[]
  readonly modules: readonly TestModule[]
  readonly guarded: readonly GuardedEntry[]
  /** The `D-n` rows of `conformance/divergences.md`. */
  readonly divergences: readonly string[]
  /** The milestone's status: `pending` gaps fail once it is `in exit` or `done`. */
  readonly status: string | null
  /**
   * M18's status, read instead of `status` for the wave-3 rows (ADR 0021 §2): their `pending`
   * gaps fail once it is `in exit` or `done`, and the thresholds of FR-LANG13 then hold for wave
   * 3. Absent, wave-3 pending gaps are not enforced.
   */
  readonly wave3Status?: string | null
  /**
   * The map's language, which decides the packages in scope (ADR 0024 §5: wave 4 in Python
   * only). Absent, it is read from the map's file name, `conformance/parity/<language>.md`, as
   * `runParityCheck` names the maps.
   */
  readonly language?: 'python' | 'rust'
  /**
   * The status read for the wave-4 rows as `wave3Status` is for wave 3: M19's for the Python map,
   * M22's for the Rust map (`languageWave4Status`). Absent, wave-4 pending gaps are not enforced.
   */
  readonly wave4Status?: string | null
  /** M23's status, read for Rust's wave-5 rows (`wave5Status`). Absent, their pending gaps are not enforced. */
  readonly wave5Status?: string | null
}

const GAP_REASON = /^(?:ts-only: \S.*|divergence (D-\d+)|pending T\d+[a-z]?)$/
const ENFORCED = /^(?:in exit|done)\b/i

/** How many entries of `file` a language ports, counting each title as often as tests carry it. */
function portedCounts(
  suite: ReadonlyMap<string, SuiteFile>,
  modules: readonly TestModule[],
  problems: string[],
): Map<string, Map<string, number>> {
  const carried = new Map<string, Map<string, number>>()
  for (const module of modules) {
    if (module.ports.length === 0) continue
    for (const path of module.ports) {
      if (!suite.has(path))
        problems.push(`${module.path}: Ports: names ${path}, no file of the spec suite`)
    }
    for (const test of module.tests) {
      const owners = module.ports.filter((path) =>
        suite.get(path)?.entries.some((entry) => entryText(entry) === test.title),
      )
      if (test.title === null || owners.length === 0) {
        problems.push(
          `${module.path}: ${test.name} carries ${test.title === null ? 'no title' : `"${test.title}"`}, which the spec suite does not list for ${module.ports.join(', ')}`,
        )
        continue
      }
      for (const owner of owners) {
        const counts = carried.get(owner) ?? new Map<string, number>()
        counts.set(test.title, (counts.get(test.title) ?? 0) + 1)
        carried.set(owner, counts)
      }
    }
  }
  return carried
}

/** The problems of one language's parity map; each names the map or a test file, and the rule. */
export function checkParity(input: ParityInput): string[] {
  const { mapPath, suite: files, guarded, divergences, status } = input
  const wave3Status = input.wave3Status ?? null
  const wave4Status = input.wave4Status ?? null
  const wave5Status = input.wave5Status ?? null
  const language = input.language ?? (/(?:^|\/)rust\.md$/.test(mapPath) ? 'rust' : 'python')
  const inScope = IN_SCOPE[language]
  const problems: string[] = []
  const suite = new Map(files.map((file) => [file.path, file]))
  const { rows, problems: unreadable } = parseParityMap(input.map)
  problems.push(...unreadable.map((problem) => `${mapPath}: ${problem}`))
  const carried = portedCounts(suite, input.modules, problems)

  const packageOf = (path: string) => path.split('/')[1] ?? ''
  const expected = new Set<string>()
  for (const file of files) {
    expected.add(inScope.has(packageOf(file.path)) ? file.path : `packages/${packageOf(file.path)}`)
  }
  const seen = new Set<string>()
  for (const row of rows) {
    const where = `${mapPath}:${row.line}: ${row.file}`
    if (seen.has(row.file)) problems.push(`${where}: duplicated row`)
    seen.add(row.file)
    if (!expected.has(row.file)) {
      problems.push(`${where}: names no file of the spec suite nor a package outside M15`)
      continue
    }
    if (!row.file.endsWith('.test.ts')) {
      const outside = files.filter((file) => packageOf(file.path) === packageOf(`${row.file}/`))
      const total = outside.reduce((sum, file) => sum + file.entries.length, 0)
      if (row.ported !== 0 || row.total !== total) {
        problems.push(`${where}: a package outside M15 reads 0 / ${total}`)
      }
      if (
        row.gaps.length !== 1 ||
        row.gaps[0]?.reason !== 'out-of-scope' ||
        row.gaps[0]?.title !== '*'
      ) {
        problems.push(`${where}: a package outside M15 has the one gap "*": out-of-scope`)
      }
      continue
    }
    const wave = languageWaveOf(row.file, language)
    const folder = row.file.split('/')[3] ?? ''
    if (packageOf(row.file) === 'testing' && row.wave === null) {
      problems.push(`${where}: a testing row is tagged wave 1 or wave 2`)
    }
    const entries = suite.get(row.file)?.entries ?? []
    const total = new Map<string, number>()
    for (const entry of entries) total.set(entryText(entry), (total.get(entryText(entry)) ?? 0) + 1)
    const ported = new Map<string, number>()
    for (const [title, count] of carried.get(row.file) ?? []) {
      ported.set(title, Math.min(count, total.get(title) ?? 0))
    }
    const portedCount = [...ported.values()].reduce((sum, count) => sum + count, 0)
    if (row.ported !== portedCount) {
      problems.push(`${where}: ported reads ${row.ported}, the tests carry ${portedCount}`)
    }
    if (row.total !== entries.length) {
      problems.push(`${where}: total reads ${row.total}, the spec suite lists ${entries.length}`)
    }
    const gapped = new Map<string, number>()
    for (const gap of row.gaps) {
      gapped.set(gap.title, (gapped.get(gap.title) ?? 0) + 1)
      const reason = GAP_REASON.exec(gap.reason)
      if (!reason) {
        problems.push(
          `${where}: gap reason "${gap.reason}" is not ts-only: <why>, divergence D-n or pending T-n`,
        )
      } else if (reason[1] !== undefined && !divergences.includes(reason[1])) {
        problems.push(`${where}: ${reason[1]} names no row of conformance/divergences.md`)
      }
      const late = wave === 3 || wave === 4 || wave === 5
      const milestone = late ? { 3: wave3Status, 4: wave4Status, 5: wave5Status }[wave] : status
      if (gap.reason.startsWith('pending') && milestone !== null && ENFORCED.test(milestone)) {
        problems.push(`${where}: "${gap.title}" is pending while the milestone is ${milestone}`)
      }
      if (late && STRICT_FOLDERS.includes(folder) && gap.reason.startsWith('ts-only')) {
        problems.push(
          `${where}: "${gap.title}" is an entry of a strict folder, which takes no ts-only gap`,
        )
      }
      const isGuarded = guarded.some(
        (entry) => entry.file === row.file && entry.title === gap.title,
      )
      if (isGuarded && !gap.reason.startsWith('pending')) {
        problems.push(
          `${where}: "${gap.title}" is a guarded entry, which takes no ts-only or divergence gap`,
        )
      }
    }
    for (const [title, count] of total) {
      const unported = count - (ported.get(title) ?? 0)
      const listed = gapped.get(title) ?? 0
      if (listed < unported)
        problems.push(`${where}: "${title}" is not ported and missing from the gaps`)
      if (listed > unported)
        problems.push(`${where}: "${title}" is listed in the gaps more than it is unported`)
    }
    for (const title of gapped.keys()) {
      if (!total.has(title)) problems.push(`${where}: gap "${title}" is not an entry of the file`)
    }
  }
  for (const path of expected) {
    if (!seen.has(path)) problems.push(`${mapPath}: ${path}: missing row`)
  }
  for (const entry of guarded) {
    if (!suite.get(entry.file)?.entries.some((item) => entryText(item) === entry.title)) {
      problems.push(`conformance/guarded.json: "${entry.title}" is not an entry of ${entry.file}`)
    }
  }
  if (wave3Status !== null && ENFORCED.test(wave3Status)) {
    const thresholds = waveThresholds(input.map, 3, guarded).problems
    problems.push(...thresholds.map((problem) => `${mapPath}: wave 3: ${problem}`))
  }
  if (wave4Status !== null && ENFORCED.test(wave4Status)) {
    const packages = language === 'python' ? WAVE_4 : RUST_WAVE_4
    const thresholds = waveThresholds(input.map, 4, guarded, {}, packages).problems
    problems.push(...thresholds.map((problem) => `${mapPath}: wave 4: ${problem}`))
  }
  if (language === 'rust' && wave5Status !== null && ENFORCED.test(wave5Status)) {
    const thresholds = waveThresholds(input.map, 5, guarded, {}, RUST_WAVE_5).problems
    problems.push(...thresholds.map((problem) => `${mapPath}: wave 5: ${problem}`))
  }
  return problems
}

/** The `testing` test files of wave 1, by the module they test (ADR 0018, section 9). */
export const TESTING_WAVE_1 = [
  'packages/testing/test/contracts/model-port-cases.test.ts',
  'packages/testing/test/contracts/run-store-contract.test.ts',
  'packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts',
  'packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts',
  'packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts',
  'packages/testing/test/usage/draw-repeatable-random-values.test.ts',
  'packages/testing/test/usage/forbid-network-access-in-tests.test.ts',
  'packages/testing/test/usage/pin-the-clock-and-ids.test.ts',
  'packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts',
  'packages/testing/test/usage/replay-recorded-http-exchanges.test.ts',
  'packages/testing/test/usage/script-a-model.test.ts',
]
/** The task that ports each wave, by language: the `pending` reason of the first maps. */
const PENDING: Readonly<Record<string, readonly [wave1: string, wave2: string]>> = {
  python: ['pending T11', 'pending T20'],
  rust: ['pending T18', 'pending T21'],
}

/** The wave of a reference test file: 1, 2, 3 (M18), or `null` outside the waves. */
export function waveOf(path: string): 1 | 2 | 3 | null {
  const name = path.split('/')[1] ?? ''
  if (name === 'testing') return TESTING_WAVE_1.includes(path) ? 1 : 2
  if (WAVE_1.includes(name)) return 1
  if (WAVE_2.includes(name)) return 2
  return WAVE_3.includes(name) ? 3 : null
}

/**
 * A language's first parity map (M15): nothing ported, every entry of waves 1 and 2 pending its
 * wave's task, and one `out-of-scope` row per other package, wave 3 included, as it was then.
 */
export function initialParityMap(
  suite: readonly SuiteFile[],
  language: string,
  title: string,
): string {
  const [pending1, pending2] = PENDING[language] ?? ['pending T0', 'pending T0']
  const rows: string[] = []
  const outside = new Map<string, number>()
  for (const file of suite) {
    const wave = waveOf(file.path)
    if (wave === null || wave === 3) {
      const name = `packages/${file.path.split('/')[1] ?? ''}`
      outside.set(name, (outside.get(name) ?? 0) + file.entries.length)
      continue
    }
    const reason = wave === 1 ? pending1 : pending2
    rows.push(
      formatRow({
        file: file.path,
        wave: file.path.startsWith('packages/testing/') ? `wave ${wave}` : null,
        ported: 0,
        total: file.entries.length,
        gaps: file.entries.map((entry) => ({ title: entryText(entry), reason })),
      }),
    )
  }
  for (const [name, total] of outside) {
    rows.push(
      formatRow({
        file: name,
        wave: null,
        ported: 0,
        total,
        gaps: [{ title: '*', reason: 'out-of-scope' }],
      }),
    )
  }
  return [
    `# Parity map: ${title}`,
    '',
    `One row per reference test file of the waves at the spec pin, and one per package outside M15 ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4). \`check-parity\` counts the entries the ${title} tests carry, from each test module's \`Ports:\` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: \`ts-only: <why>\`, \`divergence D-n\` or \`pending T-n\`.`,
    '',
    '| Reference file | Ported | Gaps |',
    '|---|---|---|',
    ...rows,
    '',
  ].join('\n')
}

/** The languages that have a parity map. */
export const LANGUAGES = ['python', 'rust'] as const

/** Runs the parity check of every language under `root`. */
export async function runParityCheck(
  root: string,
): Promise<{ exitCode: number; out: string[]; err: string[] }> {
  const read = (path: string) => readFile(join(root, path), 'utf8')
  const suite: { files: SuiteFile[] } = JSON.parse(await read('conformance/spec-suite.json'))
  const guarded: { entries: GuardedEntry[] } = JSON.parse(await read('conformance/guarded.json'))
  const divergences = [
    ...(await read('conformance/divergences.md')).matchAll(/^\| (D-\d+) \|/gm),
  ].map((match) => match[1] ?? '')
  const plan = await read('docs/context/plan.md')
  const statuses = waveStatuses(plan)
  const out: string[] = []
  const err: string[] = []
  for (const language of LANGUAGES) {
    const mapPath = `conformance/parity/${language}.md`
    const problems = checkParity({
      mapPath,
      map: await read(mapPath),
      suite: suite.files,
      modules: await readTestModules(root, language),
      guarded: guarded.entries,
      divergences,
      status: statuses.m15,
      wave3Status: statuses.m18,
      language,
      wave4Status: languageWave4Status(statuses, language),
      wave5Status: wave5Status(plan),
    })
    err.push(...problems.map((problem) => `check-parity: ${problem}`))
    const { rows } = parseParityMap(await read(mapPath))
    const ported = rows.reduce((sum, row) => sum + row.ported, 0)
    const total = rows
      .filter((row) => row.file.endsWith('.test.ts'))
      .reduce((sum, row) => sum + row.total, 0)
    out.push(`check-parity: ${language}: ${ported} of ${total} entries ported, ${rows.length} rows`)
  }
  return { exitCode: err.length === 0 ? 0 : 1, out, err }
}

/** The folders whose entries are ported or a divergence, never ts-only (FR-LANG13). */
const STRICT_FOLDERS = ['acceptance', 'unit', 'conformance', 'contracts', 'endpoints']

/**
 * Whether a usage gap leaves the denominator of the ported share: `ts-only`, or a documented
 * divergence (FR-LANG13, FR-LANG31; maintainer, 6 Dec: one counting rule for both waves).
 */
export const uncountedUsageGap = (reason: string): boolean =>
  reason.startsWith('ts-only: ') || /^divergence D-\d+$/.test(reason)

/** The usage entries of a package that the ported share counts, and how many are ported. */
export type UsageShare = { readonly ported: number; readonly counted: number }

/**
 * The thresholds of FR-LANG13 over the rows of one wave of a parity map (`testing` rows by their
 * wave mark; wave 3 is M18's, ADR 0021 §2; wave 4 is M19's in Python, ADR 0024 §5, and M22's in
 * Rust, ADR 0027 §7, whose `packages` are `RUST_WAVE_4`; wave 5 is M23's in Rust, whose `packages`
 * are `RUST_WAVE_5`): no `pending` gap; every strict entry ported or a divergence; every guarded entry
 * ported; every usage gap `ts-only` or a divergence; per package, at least 90 % of the counted
 * usage entries ported. Rows named in `awaiting` are skipped; `packages` replaces the wave's.
 */
export function waveThresholds(
  text: string,
  wave: 1 | 2 | 3 | 4 | 5,
  guarded: readonly GuardedEntry[],
  awaiting: Readonly<Record<string, string>> = {},
  packages: readonly string[] = [WAVE_1, WAVE_2, WAVE_3, WAVE_4][wave - 1] ?? [],
): { problems: string[]; shares: Map<string, UsageShare> } {
  const problems: string[] = []
  const shares = new Map<string, UsageShare>()
  for (const row of parseParityMap(text).rows) {
    const [, pkg = '', , folder = ''] = row.file.split('/')
    const inWave = pkg === 'testing' ? row.wave === `wave ${wave}` : packages.includes(pkg)
    if (!inWave || awaiting[row.file] !== undefined) continue
    for (const gap of row.gaps) {
      const where = `${row.file}: "${gap.title}"`
      if (gap.reason.startsWith('pending')) problems.push(`${where} is pending`)
      if (STRICT_FOLDERS.includes(folder) && !/^divergence D-\d+$/.test(gap.reason)) {
        problems.push(`${where} is neither ported nor a divergence`)
      }
      if (folder === 'usage' && !uncountedUsageGap(gap.reason)) {
        problems.push(`${where} is a usage entry neither ported, ts-only nor a divergence`)
      }
      if (guarded.some((entry) => entry.file === row.file && entry.title === gap.title)) {
        problems.push(`${row.file}: guarded "${gap.title}" is not ported`)
      }
    }
    if (folder === 'usage') {
      const left = row.gaps.filter((gap) => uncountedUsageGap(gap.reason)).length
      const { ported, counted } = shares.get(pkg) ?? { ported: 0, counted: 0 }
      shares.set(pkg, { ported: ported + row.ported, counted: counted + row.total - left })
    }
  }
  for (const [pkg, { ported, counted }] of shares) {
    if (ported < 0.9 * counted) {
      problems.push(`${pkg}: ${ported} of ${counted} counted usage entries ported`)
    }
  }
  return { problems, shares }
}
