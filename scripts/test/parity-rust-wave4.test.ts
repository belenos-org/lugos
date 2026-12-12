// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RPP1 and FR-RPP2 (ADR 0027 §7 and §8): Rust's wave 4 (`mcp`, `a2a`) in the parity check and
// the size report. Each `mcp` and `a2a` reference test file has its row in the Rust map, while
// `a2ui`, `ag-ui` and `elysia` keep one `out-of-scope` row each; a pending Rust wave-4 gap is read
// against M22's status, Python's wave 4 still against M19's; a strict-folder entry never takes a
// ts-only gap; once M22 is in exit, the thresholds of FR-LANG13 hold for Rust's wave 4 (`mcp` and
// `a2a` only); and a Rust wave-4 crate above its tripwire, or a crate with no size target, fails
// `bun run size` naming it and its number.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkParity,
  type GuardedEntry,
  languageWave4Status,
  languageWaveOf,
  type ParityInput,
  presentRustWave4,
  RUST_WAVE_4,
  readRustModule,
  readTestModules,
  runParityCheck,
  type SuiteFile,
  type TestModule,
  WAVE_4,
  waveStatuses,
  waveThresholds,
} from '../lib/parity.ts'
import {
  languageSizeFailures,
  measureRust,
  SIZE_TARGETS_RS,
  SIZE_TRIPWIRES_RS,
} from '../lib/size-languages.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const suite: SuiteFile[] = JSON.parse(read('conformance/spec-suite.json')).files
const guarded: GuardedEntry[] = JSON.parse(read('conformance/guarded.json')).entries
const divergences = [...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \|/gm)].map(
  (match) => match[1] ?? '',
)
const map = read('conformance/parity/rust.md')
const pythonMap = read('conformance/parity/python.md')
const rustModules = await readTestModules(ROOT, 'rust')
const pythonModules = await readTestModules(ROOT, 'python')

/** A strict `mcp` file with two entries, a strict `a2a` one, and an earlier wave's file. */
const ROUNDS = 'packages/mcp/test/unit/rounds.test.ts'
const IMPORTS = 'packages/a2a/test/unit/imports.test.ts'
const A2UI = 'packages/a2ui/test/usage/let-the-model-repair-an-invalid-interface.test.ts'
const TOOL_LOOP = 'packages/core/test/acceptance/tool-loop.test.ts'
const IN_EXIT = 'in exit (2026-12-30)'
const MAP = 'conformance/parity/rust.md'

const titlesOf = (file: string) =>
  (suite.find((item) => item.path === file)?.entries ?? []).map(
    (entry) => entry.title ?? entry.source ?? '',
  )
const rowOf = (text: string, file: string) =>
  text.split('\n').find((line) => line.startsWith(`| \`${file}\``)) ?? ''
const gap = (title: string, reason: string) => `${JSON.stringify(title)}: ${reason}`
const withRow = (file: string, row: string) => map.replace(rowOf(map, file), row)
const lineOf = (text: string, file: string) => text.split('\n').indexOf(rowOf(text, file)) + 1

/** A row of `file` whose first entry is ported and whose second carries `reason`. */
const halfRow = (file: string, reason: string) =>
  `| \`${file}\` | 1 / 2 | ${gap(titlesOf(file)[1] ?? '', reason)} |`
/** A Rust test file porting the first entry of `file`, standing in for any real port of it. */
const halfModule = (file: string, path: string) =>
  readRustModule(
    path,
    [`//! Ports: ${file}`, '', `/// ${titlesOf(file)[0] ?? ''}`, '#[test]', 'fn first() {}'].join(
      '\n',
    ),
  )
const planted = (file: string, path: string): TestModule[] => [
  ...rustModules.filter((module) => !module.ports.includes(file)),
  halfModule(file, path),
]

const input = (overrides: Partial<ParityInput>): ParityInput => ({
  mapPath: MAP,
  map,
  suite,
  modules: rustModules,
  guarded,
  divergences,
  status: 'done (2026-12-06)',
  wave3Status: 'done (2026-12-08)',
  language: 'rust',
  wave4Status: 'approved',
  ...overrides,
})
const check = (overrides: Partial<ParityInput>) => checkParity(input(overrides))

describe('Rust wave 4 in the parity check', () => {
  it('FR-RPP1: given Rust map rows (an mcp row ported, one pending T4, a divergence naming no row, a ts-only gap in a strict a2a file, an out-of-scope row left for packages/mcp, the out-of-scope row of a2ui) and the Python map unchanged, when check-parity runs with M22 proposed, then in exit, then the ported row passes, the pending gap passes until M22 is in exit, the unknown divergence, the strict ts-only gap and the packages/mcp row fail, the remaining out-of-scope row passes, and Python’s wave 4 still reads M19’s status', async () => {
    expect(RUST_WAVE_4).toEqual(['mcp', 'a2a'])
    expect(WAVE_4).toEqual(['a2ui', 'ag-ui', 'elysia', 'mcp', 'a2a'])
    expect(languageWaveOf(ROUNDS, 'rust')).toBe(4)
    expect(languageWaveOf(IMPORTS, 'rust')).toBe(4)
    expect(languageWaveOf(ROUNDS, 'python')).toBe(4)
    expect(languageWaveOf(A2UI, 'rust')).toBeNull()
    expect(languageWaveOf(A2UI, 'python')).toBe(4)
    expect(languageWaveOf(TOOL_LOOP, 'rust')).toBe(1)
    expect(RUST_WAVE_4.filter((name) => presentRustWave4(ROOT).includes(name))).toEqual(
      presentRustWave4(ROOT),
    )

    // The real maps: in Rust a row per mcp and a2a reference test file and no package row for
    // them, an out-of-scope row for a2ui, ag-ui and elysia being M23's (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved"); Python unchanged.
    const real = await runParityCheck(ROOT)
    expect(real.err).toEqual([])
    for (const file of suite.filter((item) =>
      RUST_WAVE_4.includes(item.path.split('/')[1] ?? ''),
    )) {
      expect(rowOf(map, file.path), file.path).not.toBe('')
    }
    for (const name of RUST_WAVE_4) expect(rowOf(map, `packages/${name}`), name).toBe('')
    for (const name of ['a2ui']) {
      expect(rowOf(map, `packages/${name}`), name).toMatch(/\| 0 \/ \d+ \| "\*": out-of-scope \|$/)
      expect(rowOf(pythonMap, `packages/${name}`), name).toBe('')
    }
    expect(check({})).toEqual([])

    // Ported, with a pending gap: passes while M22 is proposed, fails once it is in exit.
    const rustPath = 'rust/mcp/tests/unit_rounds.rs'
    const pending = { map: withRow(ROUNDS, halfRow(ROUNDS, 'pending T4')) }
    const modules = planted(ROUNDS, rustPath)
    expect(check({ ...pending, modules, wave4Status: 'proposed' })).toEqual([])
    expect(check({ ...pending, modules, wave4Status: IN_EXIT })).toContain(
      `${MAP}:${lineOf(map, ROUNDS)}: ${ROUNDS}: ${JSON.stringify(titlesOf(ROUNDS)[1])} is pending while the milestone is ${IN_EXIT}`,
    )

    // A divergence naming no row, and a ts-only gap on a strict a2a entry, fail at any status.
    const unknown = check({
      map: withRow(ROUNDS, halfRow(ROUNDS, 'divergence D-999')),
      modules,
    })
    expect(unknown).toEqual([
      `${MAP}:${lineOf(map, ROUNDS)}: ${ROUNDS}: D-999 names no row of conformance/divergences.md`,
    ])
    const tsOnly = check({
      map: withRow(IMPORTS, halfRow(IMPORTS, 'ts-only: no such runtime')),
      modules: planted(IMPORTS, 'rust/a2a/tests/unit_imports.rs'),
    })
    expect(tsOnly).toEqual([
      `${MAP}:${lineOf(map, IMPORTS)}: ${IMPORTS}: ${JSON.stringify(titlesOf(IMPORTS)[1])} is an entry of a strict folder, which takes no ts-only gap`,
    ])

    // An out-of-scope row left for packages/mcp fails, and its files' rows are missing.
    const mcpFiles = suite.filter((file) => file.path.startsWith('packages/mcp/'))
    const total = mcpFiles.reduce((sum, file) => sum + file.entries.length, 0)
    const outside = mcpFiles.reduce(
      (text, file, index) =>
        text.replace(
          `${rowOf(text, file.path)}\n`,
          index === 0 ? `| \`packages/mcp\` | 0 / ${total} | "*": out-of-scope |\n` : '',
        ),
      map,
    )
    const outOfScope = check({ map: outside })
    expect(outOfScope).toContain(
      `${MAP}:${lineOf(map, mcpFiles[0]?.path ?? '')}: packages/mcp: names no file of the spec suite nor a package outside M15`,
    )
    expect(outOfScope).toContain(`${MAP}: ${ROUNDS}: missing row`)

    // Python's wave 4 reads M19's status, Rust's M22's; the earlier waves are unchanged.
    const plan = [
      ['M15', 'done (2026-12-06).'],
      ['M18', 'done (2026-12-08).'],
      ['M19', 'done (2026-12-10).'],
      ['M22', 'in exit (2026-12-30).'],
    ]
      .map(([name, status]) => `## ${name} — specification\n\n**Status:** ${status}\n`)
      .join('\n')
    const statuses = waveStatuses(plan)
    expect(statuses).toEqual({
      m15: 'done (2026-12-06).',
      m18: 'done (2026-12-08).',
      m19: 'done (2026-12-10).',
      m22: 'in exit (2026-12-30).',
    })
    expect(languageWave4Status(statuses, 'python')).toBe('done (2026-12-10).')
    expect(languageWave4Status(statuses, 'rust')).toBe('in exit (2026-12-30).')
    expect(waveStatuses(read('docs/context/plan.md')).m22).toMatch(
      /^(?:approved|in progress|in exit|done)\b/,
    )
    const python = {
      mapPath: 'conformance/parity/python.md',
      map: pythonMap,
      modules: pythonModules,
      language: 'python' as const,
    }
    expect(check({ ...python, wave4Status: languageWave4Status(statuses, 'python') })).toEqual([])
  })

  it('FR-RPP2: given Rust wave-4 usage rows at 89 % and at 90 % ported once ts-only and divergence gaps leave the denominator, and an a2ui row left pending, when the thresholds are read and check-parity runs with M22 in exit, then below fails naming the crate, 90 % passes, and the a2ui row is not read', () => {
    const rows = (ported: number) =>
      [
        '| Reference file | Ported | Gaps |',
        '|---|---|---|',
        `| \`packages/mcp/test/usage/a.test.ts\` | ${ported} / 101 | "x": ts-only: no such runtime |`,
        '| `packages/a2a/test/usage/b.test.ts` | 1 / 2 | "y": divergence D-3 |',
        '| `packages/a2ui/test/usage/c.test.ts` | 0 / 1 | "z": pending T4 |',
        '',
      ].join('\n')
    const below = waveThresholds(rows(89), 4, guarded, {}, RUST_WAVE_4)
    expect(below.problems).toEqual(['mcp: 89 of 100 counted usage entries ported'])
    expect(Object.fromEntries(below.shares)).toEqual({
      mcp: { ported: 89, counted: 100 },
      a2a: { ported: 1, counted: 1 },
    })
    expect(waveThresholds(rows(90), 4, guarded, {}, RUST_WAVE_4).problems).toEqual([])

    // check-parity applies them to the Rust map once M22 is in exit, not before. The map and
    // modules are planted as before the ports: every wave-4 row of the real map reset to 0 / N
    // with its `pending T4` (mcp) or `pending T5` (a2a) gaps, and no module porting them, so the
    // case holds whatever the tasks have ported (corrected in M22 T4, approved by the
    // coordinator: the test read the real map, which T4 must change).
    const usage = suite.filter((file) => file.path.startsWith('packages/mcp/test/usage/'))
    const counted = usage.reduce((sum, file) => sum + file.entries.length, 0)
    const wave4 = (path: string) => RUST_WAVE_4.some((name) => path.startsWith(`packages/${name}/`))
    const unported = rustModules.filter((module) => !module.ports.some(wave4))
    const pending = suite
      .filter((file) => wave4(file.path) && rowOf(map, file.path) !== '')
      .reduce((text, file) => {
        const task = file.path.startsWith('packages/mcp/') ? 'T4' : 'T5'
        const gaps = titlesOf(file.path).map((title) => gap(title, `pending ${task}`))
        const row = `| \`${file.path}\` | 0 / ${gaps.length} | ${gaps.join('<br>')} |`
        return text.replace(rowOf(text, file.path), row)
      }, map)
    expect(check({ map: pending, modules: unported, wave4Status: IN_EXIT })).toContain(
      `${MAP}: wave 4: mcp: 0 of ${counted} counted usage entries ported`,
    )
    expect(
      check({ map: pending, modules: unported, wave4Status: 'in progress' }).filter((problem) =>
        problem.includes('wave 4:'),
      ),
    ).toEqual([])
  })
})

describe('Rust wave 4 in the size report', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const lines = (count: number) =>
    `${Array.from({ length: count }, () => 'const X: u8 = 1;').join('\n')}\n`

  it('FR-RPP2: given lugos-mcp above its tripwire, lugos-a2a at its tripwire and a crate with no size target, when bun run size runs, then the first and the last fail naming the crate and the number', async () => {
    expect(SIZE_TARGETS_RS).toMatchObject({ core: 4230, mcp: 1600, a2a: 1250 })
    expect(SIZE_TRIPWIRES_RS).toMatchObject({ mcp: 1450, a2a: 1100 })

    root = mkdtempSync(join(tmpdir(), 'lugos-size-rust-wave4-'))
    // A TypeScript tree the layout accepts: one package and one API snapshot.
    put('typescript/packages/core/package.json', '{ "name": "@lugos/core", "files": ["dist"] }\n')
    put('typescript/api/core.d.ts', 'export {}\n')
    put('rust/mcp/Cargo.toml', '[package]\nname = "lugos-mcp"\n')
    put('rust/mcp/src/lib.rs', lines(1451))
    put('rust/a2a/Cargo.toml', '[package]\nname = "lugos-a2a"\n')
    put('rust/a2a/src/lib.rs', lines(1100))
    put('rust/lpi/Cargo.toml', '[package]\nname = "lugos-lpi"\n')
    put('rust/lpi/src/lib.rs', lines(2))

    const expected = [
      'rust lugos-lpi has 2 non-test lines and no size target (ADR 0021 §9)',
      'rust lugos-mcp has 1451 non-test lines, above its tripwire of 1450 (ADR 0021 §9)',
    ]
    expect(
      languageSizeFailures(await measureRust(root, SIZE_TARGETS_RS), SIZE_TRIPWIRES_RS),
    ).toEqual(expected)
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/report-size.ts')], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(run.status).toBe(1)
    for (const failure of expected) expect(run.stderr).toContain(`size: error: ${failure}`)
    expect(run.stderr).not.toContain('lugos-a2a has')
  })
})
