// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRO1 and FR-PRO2 (ADR 0024 §5 and §6): wave 4 (`a2ui`, `ag-ui`, `elysia`, `mcp`, `a2a`) in the
// parity check and the size report, for Python only. Each wave-4 reference test file has its row in
// the Python map, while the Rust map keeps one `out-of-scope` row per package; a pending wave-4 gap
// is read against M19's status, those of waves 1 to 3 still against M15's and M18's; a
// strict-folder entry never takes a ts-only gap; once M19 is in exit, the thresholds of FR-LANG13
// hold for wave 4; and a wave-4 package above its tripwire, or with no size target, fails `bun run
// size` naming it and its number.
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
  RUST_WAVE_4,
  RUST_WAVE_5,
  readPythonModule,
  readTestModules,
  runParityCheck,
  type SuiteFile,
  type TestModule,
  WAVE_4,
  waveOf,
  waveStatuses,
  waveThresholds,
} from '../lib/parity.ts'
import {
  languageSizeFailures,
  measurePython,
  SIZE_TARGETS_PY,
  SIZE_TRIPWIRES_PY,
} from '../lib/size-languages.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const suite: SuiteFile[] = JSON.parse(read('conformance/spec-suite.json')).files
const guarded: GuardedEntry[] = JSON.parse(read('conformance/guarded.json')).entries
const divergences = [...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \|/gm)].map(
  (match) => match[1] ?? '',
)
const map = read('conformance/parity/python.md')
const rustMap = read('conformance/parity/rust.md')
const pythonModules = await readTestModules(ROOT, 'python')
const rustModules = await readTestModules(ROOT, 'rust')

/** A usage file of wave 4 with two entries (pending T3), and a strict one (pending T6). */
const REPAIR = 'packages/a2ui/test/usage/let-the-model-repair-an-invalid-interface.test.ts'
const ROUNDS = 'packages/mcp/test/unit/rounds.test.ts'
const TOOL_LOOP = 'packages/core/test/acceptance/tool-loop.test.ts'
const ROUTED = 'packages/models/test/acceptance/routed-model.test.ts'
const IN_EXIT = 'in exit (2026-12-30)'
const PACKAGES = ['a2ui', 'ag-ui', 'elysia', 'mcp', 'a2a']

const titlesOf = (file: string) =>
  (suite.find((item) => item.path === file)?.entries ?? []).map(
    (entry) => entry.title ?? entry.source ?? '',
  )
const rowOf = (text: string, file: string) =>
  text.split('\n').find((line) => line.startsWith(`| \`${file}\``)) ?? ''
const gap = (title: string, reason: string) => `${JSON.stringify(title)}: ${reason}`
const withRow = (file: string, row: string) => map.replace(rowOf(map, file), row)

/** A row of `file` whose first entry is ported and whose second carries `reason`. */
const halfRow = (file: string, reason: string) =>
  `| \`${file}\` | 1 / 2 | ${gap(titlesOf(file)[1] ?? '', reason)} |`
/** A Python module porting the first entry of `file`, standing in for any real port of it. */
const halfModule = (file: string, path: string) =>
  readPythonModule(
    path,
    [
      `# Ports: ${file}`,
      'class Planted(OfflineAsyncTestCase):',
      '    async def test_first(self) -> None:',
      `        """${titlesOf(file)[0] ?? ''}"""`,
    ].join('\n'),
  )
const planted = (file: string, path: string): TestModule[] => [
  ...pythonModules.filter((module) => !module.ports.includes(file)),
  halfModule(file, path),
]

const input = (overrides: Partial<ParityInput>): ParityInput => ({
  mapPath: 'conformance/parity/python.md',
  map,
  suite,
  modules: pythonModules,
  guarded,
  divergences,
  status: 'done (2026-12-06)',
  wave3Status: 'done (2026-12-08)',
  language: 'python',
  wave4Status: 'proposed',
  ...overrides,
})
const check = (overrides: Partial<ParityInput>) => checkParity(input(overrides))

describe('wave 4 in the parity check', () => {
  it('FR-PRO1: given parity maps with wave-4 rows (a Python row ported, one pending T3, a divergence naming no row, a ts-only gap in a strict file, an out-of-scope Python row for a wave-4 package) and the Rust map with its out-of-scope row, when check-parity runs with M19 proposed, then in exit, then the ported row passes, the pending gap passes until M19 is in exit, the unknown divergence, the strict ts-only gap and the Python out-of-scope row fail, the Rust rows pass, and waves 1 to 3 still read M15’s and M18’s status', async () => {
    expect(WAVE_4).toEqual(PACKAGES)
    expect(languageWaveOf(ROUNDS, 'python')).toBe(4)
    // Rust ports mcp and a2a as its own wave 4 (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
    expect(languageWaveOf(ROUNDS, 'rust')).toBe(4)
    expect(languageWaveOf(REPAIR, 'rust')).toBeNull()
    expect(languageWaveOf(TOOL_LOOP, 'python')).toBe(1)
    expect(languageWaveOf(ROUTED, 'rust')).toBe(3)
    expect(waveOf(ROUNDS)).toBeNull()

    // The real maps: in Python a row per wave-4 reference test file and no package row; in Rust
    // a row per file of mcp and a2a, and of ag-ui and elysia since M23, and a2ui's package row
    // (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved").
    const rustRows = [...RUST_WAVE_4, ...RUST_WAVE_5]
    const real = await runParityCheck(ROOT)
    expect(real.err).toEqual([])
    for (const file of suite.filter((item) => PACKAGES.includes(item.path.split('/')[1] ?? ''))) {
      const rust = rustRows.includes(file.path.split('/')[1] ?? '')
      expect(rowOf(map, file.path), file.path).not.toBe('')
      expect(rowOf(rustMap, file.path) !== '', file.path).toBe(rust)
    }
    for (const name of PACKAGES) {
      expect(rowOf(map, `packages/${name}`), name).toBe('')
      if (rustRows.includes(name)) expect(rowOf(rustMap, `packages/${name}`), name).toBe('')
      else {
        expect(rowOf(rustMap, `packages/${name}`), name).toMatch(
          /\| 0 \/ \d+ \| "\*": out-of-scope \|$/,
        )
      }
    }

    // Ported, with a pending gap: passes while M19 is proposed, fails once it is in exit.
    const pythonPath = 'python/a2ui/tests/usage/test_repair.py'
    const pending = { map: withRow(REPAIR, halfRow(REPAIR, 'pending T3')) }
    const modules = planted(REPAIR, pythonPath)
    expect(check({ ...pending, modules })).toEqual([])
    const atExit = check({ ...pending, modules, wave4Status: IN_EXIT })
    const line = map.split('\n').indexOf(rowOf(map, REPAIR)) + 1
    expect(atExit).toContain(
      `conformance/parity/python.md:${line}: ${REPAIR}: ${JSON.stringify(titlesOf(REPAIR)[1])} is pending while the milestone is ${IN_EXIT}`,
    )

    // A divergence naming no row, and a ts-only gap on a strict entry, fail at any status.
    const roundsModules = planted(ROUNDS, 'python/mcp/tests/unit/test_rounds.py')
    const unknown = check({
      map: withRow(ROUNDS, halfRow(ROUNDS, 'divergence D-999')),
      modules: roundsModules,
    })
    expect(unknown).toEqual([
      expect.stringMatching(
        /rounds\.test\.ts: D-999 names no row of conformance\/divergences\.md$/,
      ),
    ])
    const tsOnly = check({
      map: withRow(ROUNDS, halfRow(ROUNDS, 'ts-only: no such runtime')),
      modules: roundsModules,
    })
    expect(tsOnly).toEqual([
      expect.stringMatching(
        /rounds\.test\.ts: ".*" is an entry of a strict folder, which takes no ts-only gap$/,
      ),
    ])

    // An out-of-scope row left in Python for a wave-4 package fails.
    const a2uiFiles = suite.filter((file) => file.path.startsWith('packages/a2ui/'))
    const total = a2uiFiles.reduce((sum, file) => sum + file.entries.length, 0)
    const outside = a2uiFiles.reduce(
      (text, file, index) =>
        text.replace(
          `${rowOf(text, file.path)}\n`,
          index === 0 ? `| \`packages/a2ui\` | 0 / ${total} | "*": out-of-scope |\n` : '',
        ),
      map,
    )
    const outOfScope = check({ map: outside })
    expect(outOfScope).toContain(
      `conformance/parity/python.md:${map.split('\n').indexOf(rowOf(map, a2uiFiles[0]?.path ?? '')) + 1}: packages/a2ui: names no file of the spec suite nor a package outside M15`,
    )
    expect(outOfScope).toContain(`conformance/parity/python.md: ${REPAIR}: missing row`)

    // The Rust map keeps its out-of-scope row, and its wave-4 rows read M22's status,
    // not M19's (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
    const rustInput = {
      mapPath: 'conformance/parity/rust.md',
      map: rustMap,
      modules: rustModules,
      language: 'rust' as const,
    }
    const statuses = waveStatuses(read('docs/context/plan.md'))
    expect(check({ ...rustInput, wave4Status: languageWave4Status(statuses, 'rust') })).toEqual([])
    expect(languageWave4Status(statuses, 'python')).toBe(statuses.m19)
    // Without a language, the map's file name gives it, as runParityCheck names the maps.
    const { language: _python, ...unnamedPython } = input({})
    expect(checkParity(unnamedPython)).toEqual([])
    const { language: _rust, ...unnamedRust } = input({
      mapPath: 'conformance/parity/rust.md',
      map: rustMap,
      modules: rustModules,
    })
    expect(checkParity(unnamedRust)).toEqual([])

    // Waves 1 to 3 read M15's and M18's status, not M19's.
    const [firstLoop = '', ...restLoop] = titlesOf(TOOL_LOOP)
    const loopRow = `| \`${TOOL_LOOP}\` | 0 / ${restLoop.length + 1} | ${[firstLoop, ...restLoop]
      .map((title) => gap(title, 'pending T11'))
      .join('<br>')} |`
    const routedRow = `| \`${ROUTED}\` | 1 / 2 | ${gap(titlesOf(ROUTED)[1] ?? '', 'pending T4')} |`
    const earlier = {
      map: withRow(TOOL_LOOP, loopRow).replace(rowOf(map, ROUTED), routedRow),
      modules: [
        ...pythonModules.filter(
          (module) => !module.ports.includes(TOOL_LOOP) && !module.ports.includes(ROUTED),
        ),
        halfModule(ROUTED, 'python/models/tests/acceptance/test_routed_model.py'),
      ],
      status: 'approved',
      wave3Status: 'approved',
    }
    const mentions = (problems: string[]) =>
      problems.filter((problem) => problem.includes(TOOL_LOOP) || problem.includes(ROUTED))
    expect(mentions(check({ ...earlier, wave4Status: IN_EXIT }))).toEqual([])
    const enforced = mentions(check({ ...earlier, status: IN_EXIT, wave3Status: IN_EXIT }))
    for (const [file, title] of [
      [TOOL_LOOP, firstLoop],
      [ROUTED, titlesOf(ROUTED)[1] ?? ''],
    ]) {
      expect(enforced).toContainEqual(
        expect.stringContaining(`${file}: ${JSON.stringify(title)} is pending while`),
      )
    }

    // check-parity reads M19's status from the plan.
    const plan = [
      '## M15 — specification',
      '',
      '**Status:** done (2026-12-06).',
      '',
      '## M18 — specification',
      '',
      '**Status:** done (2026-12-08).',
      '',
      '## M19 — specification',
      '',
      '**Status:** in exit (2026-12-30).',
      '',
    ].join('\n')
    expect(waveStatuses(plan)).toEqual({
      m15: 'done (2026-12-06).',
      m18: 'done (2026-12-08).',
      m19: 'in exit (2026-12-30).',
      m22: null,
    })
    expect(waveStatuses(read('docs/context/plan.md')).m19).toMatch(
      /^(?:in progress|in exit|done)\b/,
    )
  })

  it('FR-PRO2: given wave-4 usage rows at 89 % and at 90 % ported once ts-only and divergence gaps leave the denominator, when the thresholds are read and check-parity runs with M19 in exit, then below fails naming the package and 90 % passes', () => {
    const rows = (ported: number) =>
      [
        '| Reference file | Ported | Gaps |',
        '|---|---|---|',
        `| \`packages/mcp/test/usage/a.test.ts\` | ${ported} / 101 | "x": ts-only: no such runtime |`,
        '| `packages/a2a/test/usage/b.test.ts` | 1 / 2 | "y": divergence D-3 |',
        '| `packages/models/test/usage/c.test.ts` | 0 / 1 | "z": pending T4 |',
        '',
      ].join('\n')
    const below = waveThresholds(rows(89), 4, guarded)
    expect(below.problems).toEqual(['mcp: 89 of 100 counted usage entries ported'])
    expect(Object.fromEntries(below.shares)).toEqual({
      mcp: { ported: 89, counted: 100 },
      a2a: { ported: 1, counted: 1 },
    })
    expect(waveThresholds(rows(90), 4, guarded).problems).toEqual([])

    // check-parity applies them once M19 is in exit: here the Python map's mcp usage is pending.
    const usage = suite.filter((file) => file.path.startsWith('packages/mcp/test/usage/'))
    const usagePending = usage.reduce(
      (text, file) =>
        text.replace(
          rowOf(text, file.path),
          `| \`${file.path}\` | 0 / ${file.entries.length} | ${file.entries
            .map((entry) => gap(entry.title ?? entry.source ?? '', 'pending T6'))
            .join('<br>')} |`,
        ),
      map,
    )
    const unported = pythonModules.filter(
      (module) => !module.ports.some((path) => path.startsWith('packages/mcp/test/usage/')),
    )
    const atExit = check({ map: usagePending, modules: unported, wave4Status: IN_EXIT })
    expect(atExit).toContain(
      `conformance/parity/python.md: wave 4: mcp: 0 of ${usage.reduce((sum, file) => sum + file.entries.length, 0)} counted usage entries ported`,
    )
    expect(
      check({ map: usagePending, modules: unported, wave4Status: 'in progress' }).filter(
        (problem) => problem.includes('wave 4:'),
      ),
    ).toEqual([])
  })
})

describe('wave 4 in the size report', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const lines = (count: number) => `${Array.from({ length: count }, () => 'x = 1').join('\n')}\n`

  it('FR-PRO2: given a wave-4 Python package above its tripwire and one with no size target, when bun run size runs, then both fail naming the package and the number', async () => {
    expect(SIZE_TARGETS_PY).toMatchObject({ a2ui: 700, 'ag-ui': 1900, mcp: 1200, a2a: 850 })
    expect(SIZE_TRIPWIRES_PY).toMatchObject({ a2ui: 600, 'ag-ui': 1700, mcp: 1050, a2a: 750 })
    expect(SIZE_TARGETS_PY.elysia).toBeUndefined()

    root = mkdtempSync(join(tmpdir(), 'lugos-size-wave4-'))
    // A TypeScript tree the layout accepts: one package and one API snapshot.
    put('typescript/packages/core/package.json', '{ "name": "@lugos/core", "files": ["dist"] }\n')
    put('typescript/api/core.d.ts', 'export {}\n')
    put('python/mcp/pyproject.toml', '[project]\nname = "lugos-mcp"\n')
    put('python/mcp/src/lugos/mcp/__init__.py', lines(1051))
    put('python/a2a/pyproject.toml', '[project]\nname = "lugos-a2a"\n')
    put('python/a2a/src/lugos/a2a/__init__.py', lines(750))
    put('python/elysia/pyproject.toml', '[project]\nname = "lugos-elysia"\n')
    put('python/elysia/src/lugos/elysia/__init__.py', lines(4))

    const expected = [
      'python lugos-elysia has 4 non-test lines and no size target (ADR 0021 §9)',
      'python lugos-mcp has 1051 non-test lines, above its tripwire of 1050 (ADR 0021 §9)',
    ]
    expect(
      languageSizeFailures(await measurePython(root, SIZE_TARGETS_PY), SIZE_TRIPWIRES_PY),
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
