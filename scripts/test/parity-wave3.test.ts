// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRT1, FR-PRT2 and FR-PRT3 (ADR 0021 §2 and §9): wave 3 (`context`, `models`, `governance`)
// in the parity check and the size report. Each wave-3 reference test file has its row in both
// maps; a pending wave-3 gap is read against M18's status, those of waves 1 and 2 still against
// M15's; a strict-folder entry never takes a ts-only gap; once M18 is in exit, the thresholds of
// FR-LANG13 hold for wave 3 as for waves 1 and 2; and a wave-3 package above its tripwire, or any
// package without a size target, fails `bun run size` naming it and its number.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkParity,
  type GuardedEntry,
  type ParityInput,
  presentWave3,
  readPythonModule,
  readTestModules,
  runParityCheck,
  type SuiteFile,
  type TestModule,
  WAVE_3,
  waveOf,
  waveStatuses,
  waveThresholds,
} from '../lib/parity.ts'
import {
  languageSizeFailures,
  measurePython,
  measureRust,
  SIZE_TARGETS_PY,
  SIZE_TARGETS_RS,
  SIZE_TRIPWIRES_PY,
  SIZE_TRIPWIRES_RS,
} from '../lib/size-languages.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const suite: SuiteFile[] = JSON.parse(read('conformance/spec-suite.json')).files
const guarded: GuardedEntry[] = JSON.parse(read('conformance/guarded.json')).entries
const divergences = [...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \|/gm)].map(
  (match) => match[1] ?? '',
)
const map = read('conformance/parity/python.md')
const pythonModules = await readTestModules(ROOT, 'python')

const ROUTED = 'packages/models/test/acceptance/routed-model.test.ts'
const TOOL_LOOP = 'packages/core/test/acceptance/tool-loop.test.ts'
const IN_EXIT = 'in exit (2026-12-20)'

const check = (overrides: Partial<ParityInput> & { extra?: readonly TestModule[] }) => {
  const { extra = [], ...rest } = overrides
  return checkParity({
    mapPath: 'conformance/parity/python.md',
    map,
    suite,
    // A planted module stands in for the real one at its path, which may port more entries.
    modules: [
      ...pythonModules.filter((module) => !extra.some((planted) => planted.path === module.path)),
      ...extra,
    ],
    guarded,
    divergences,
    status: 'done (2026-12-06)',
    wave3Status: 'approved',
    ...rest,
  })
}
const rowOf = (text: string, file: string) =>
  text.split('\n').find((line) => line.startsWith(`| \`${file}\``)) ?? ''
const titlesOf = (file: string) =>
  (suite.find((item) => item.path === file)?.entries ?? []).map(
    (entry) => entry.title ?? entry.source ?? '',
  )
const gap = (title: string, reason: string) => `${JSON.stringify(title)}: ${reason}`

/** The routed-model row with its first entry ported and its second gapped with `reason`. */
const routedRow = (reason: string) => {
  const [, second = ''] = titlesOf(ROUTED)
  return `| \`${ROUTED}\` | 1 / 2 | ${gap(second, reason)} |`
}
/** A Python module porting the first routed-model entry. */
const routedModule = () => {
  const [first = ''] = titlesOf(ROUTED)
  return readPythonModule(
    'python/models/tests/acceptance/test_routed_model.py',
    [
      `# Ports: ${ROUTED}`,
      'class RoutedModel(OfflineAsyncTestCase):',
      '    async def test_first(self) -> None:',
      `        """${first}"""`,
    ].join('\n'),
  )
}
const withRow = (file: string, row: string) => map.replace(rowOf(map, file), row)

describe('wave 3 in the parity check', () => {
  it('FR-PRT1: given parity maps with wave-3 rows (one ported, one pending T3, one divergence naming no row, one ts-only gap in an acceptance file, one out-of-scope row left for a wave-3 package), when check-parity runs with M18 proposed, then in exit, then the ported row passes, the pending gap passes until M18 is in exit, the unknown divergence, the strict ts-only gap and the out-of-scope row fail, and waves 1 and 2 still read M15’s status', async () => {
    expect(WAVE_3).toEqual(['context', 'models', 'governance'])
    expect(waveOf('packages/context/test/acceptance/compaction.test.ts')).toBe(3)
    expect(waveOf('packages/governance/test/usage/audit-who-decided-what.test.ts')).toBe(3)
    expect(waveOf(TOOL_LOOP)).toBe(1)
    expect(waveOf('packages/mcp/test/acceptance/server.test.ts')).toBeNull()

    // The real maps: a row per wave-3 reference test file, no package row for wave 3.
    const real = await runParityCheck(ROOT)
    expect(real.err).toEqual([])
    for (const language of ['python', 'rust']) {
      const text = read(`conformance/parity/${language}.md`)
      for (const file of suite.filter((item) => waveOf(item.path) === 3)) {
        expect(rowOf(text, file.path), `${language}: ${file.path}`).not.toBe('')
      }
      for (const name of WAVE_3) expect(rowOf(text, `packages/${name}`), name).toBe('')
    }

    // Ported, with a pending gap: passes while M18 is approved, fails once it is in exit.
    const pending = withRow(ROUTED, routedRow('pending T4'))
    expect(check({ map: pending, extra: [routedModule()] })).toEqual([])
    expect(check({ map: pending, extra: [routedModule()], wave3Status: 'proposed' })).toEqual([])
    const atExit = check({ map: pending, extra: [routedModule()], wave3Status: IN_EXIT })
    expect(atExit).toContain(
      `conformance/parity/python.md:${map.split('\n').indexOf(rowOf(map, ROUTED)) + 1}: ${ROUTED}: ${JSON.stringify(titlesOf(ROUTED)[1])} is pending while the milestone is ${IN_EXIT}`,
    )

    // A divergence naming no row, and a ts-only gap on an acceptance entry, fail at any status.
    const unknown = check({
      map: withRow(ROUTED, routedRow('divergence D-999')),
      extra: [routedModule()],
    })
    expect(unknown.some((problem) => /D-999 names no row/.test(problem))).toBe(true)
    const tsOnly = check({
      map: withRow(ROUTED, routedRow('ts-only: no such runtime')),
      extra: [routedModule()],
    })
    expect(tsOnly).toEqual([
      expect.stringMatching(
        /routed-model\.test\.ts: ".*" is an entry of a strict folder, which takes no ts-only gap$/,
      ),
    ])

    // An out-of-scope row left for a wave-3 package fails; it is planted in the Rust map, whose
    // package rows stay while the Python map holds wave 4 row by row (amended in M19 T1, ADR 0024
    // §5; decisions, 10 Dec, "Maintainer: M19 approved"), before a2ui's, since the Rust map holds
    // the other packages row by row (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const outside = check({
      mapPath: 'conformance/parity/rust.md',
      map: read('conformance/parity/rust.md').replace(
        '| `packages/a2ui` |',
        '| `packages/models` | 0 / 77 | "*": out-of-scope |\n| `packages/a2ui` |',
      ),
      modules: await readTestModules(ROOT, 'rust'),
    })
    expect(outside.some((problem) => /packages\/models: names no file/.test(problem))).toBe(true)

    // Waves 1 and 2 read M15's status: a pending wave-1 gap fails when M15 is in exit only.
    const [firstLoop = '', ...restLoop] = titlesOf(TOOL_LOOP)
    const loopRow = `| \`${TOOL_LOOP}\` | 0 / ${restLoop.length + 1} | ${[firstLoop, ...restLoop]
      .map((title) => gap(title, 'pending T11'))
      .join('<br>')} |`
    const unported = pythonModules.filter((module) => !module.ports.includes(TOOL_LOOP))
    const loopPending = withRow(TOOL_LOOP, loopRow)
    const base = { map: loopPending, modules: unported }
    expect(check({ ...base, status: 'approved', wave3Status: 'approved' })).toEqual([])
    expect(
      check({ ...base, status: 'approved', wave3Status: IN_EXIT }).filter((problem) =>
        problem.includes(TOOL_LOOP),
      ),
    ).toEqual([])
    expect(
      check({ ...base, status: IN_EXIT, wave3Status: 'approved' }).some((problem) =>
        problem.includes(`${TOOL_LOOP}: ${JSON.stringify(firstLoop)} is pending while`),
      ),
    ).toBe(true)

    // check-parity reads M15's status for waves 1 and 2 and M18's for wave 3.
    const plan = [
      '## M15 — specification',
      '',
      '**Status:** done (2026-12-06).',
      '',
      '## M18 — specification',
      '',
      '**Status:** in exit (2026-12-20).',
      '',
    ].join('\n')
    // With M19's status beside them, absent from this plan (amended in M19 T1, ADR 0024 §5;
    // decisions, 10 Dec, "Maintainer: M19 approved"), and M22's (amended in M22 T1, ADR 0027 §7;
    // decisions, 11 Dec, "Maintainer: M22 approved").
    expect(waveStatuses(plan)).toEqual({
      m15: 'done (2026-12-06).',
      m18: 'in exit (2026-12-20).',
      m19: null,
      m22: null,
    })
    expect(waveStatuses(read('docs/context/plan.md')).m18).toMatch(
      /^(?:approved|in progress|in exit|done)\b/,
    )
  })

  it('FR-PRT2: given wave-3 usage rows below 90 % ported once ts-only and divergence gaps leave the denominator, and at 90 %, when the thresholds are read and check-parity runs with M18 in exit, then below fails naming the package and at 90 % passes', () => {
    const rows = (ported: number) =>
      [
        '| Reference file | Ported | Gaps |',
        '|---|---|---|',
        `| \`packages/models/test/usage/a.test.ts\` | ${ported} / 11 | "x": ts-only: no such runtime |`,
        '| `packages/context/test/usage/b.test.ts` | 1 / 2 | "y": divergence D-3 |',
        '| `packages/core/test/usage/c.test.ts` | 0 / 1 | "z": pending T11 |',
        '',
      ].join('\n')
    const below = waveThresholds(rows(8), 3, guarded)
    expect(below.problems).toEqual(['models: 8 of 10 counted usage entries ported'])
    expect(Object.fromEntries(below.shares)).toEqual({
      models: { ported: 8, counted: 10 },
      context: { ported: 1, counted: 1 },
    })
    expect(waveThresholds(rows(9), 3, guarded).problems).toEqual([])

    // check-parity applies them once M18 is in exit: here the Python map's models usage is pending,
    // whatever T4 has ported in the tree.
    const usage = suite.filter((file) => file.path.startsWith('packages/models/test/usage/'))
    const usagePending = usage.reduce(
      (text, file) =>
        text.replace(
          rowOf(text, file.path),
          `| \`${file.path}\` | 0 / ${file.entries.length} | ${file.entries
            .map((entry) => gap(entry.title ?? entry.source ?? '', 'pending T4'))
            .join('<br>')} |`,
        ),
      map,
    )
    const unportedUsage = pythonModules.filter(
      (module) => !module.ports.some((path) => path.startsWith('packages/models/test/usage/')),
    )
    const atExit = check({ map: usagePending, modules: unportedUsage, wave3Status: IN_EXIT })
    expect(
      atExit.some((problem) =>
        /^conformance\/parity\/python\.md: wave 3: models: \d+ of \d+ counted usage entries ported$/.test(
          problem,
        ),
      ),
    ).toBe(true)
    expect(check({ wave3Status: 'in progress (2026-12-07)' })).toEqual([])
  })
})

describe('the wave-3 literal of the amended gate tests', () => {
  it('lists the wave-3 package directories that exist, in WAVE_3 order, per language', () => {
    const root = mkdtempSync(join(tmpdir(), 'lugos-wave3-'))
    try {
      expect(presentWave3(root, 'python')).toEqual([])
      for (const path of ['python/models', 'rust/governance', 'rust/context']) {
        mkdirSync(join(root, path), { recursive: true })
      }
      expect(presentWave3(root, 'python')).toEqual(['models'])
      expect(presentWave3(root, 'rust')).toEqual(['context', 'governance'])
      expect(presentWave3(ROOT, 'python')).toEqual(
        WAVE_3.filter((name) => existsSync(join(ROOT, 'python', name))),
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('wave 3 in the size report', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const lines = (count: number, statement: string) =>
    `${Array.from({ length: count }, () => statement).join('\n')}\n`

  it('FR-PRT3: given a Python and a Rust wave-3 package above its tripwire, and a package of each language without a size target, when bun run size runs, then each fails naming the package and the number', async () => {
    expect(SIZE_TARGETS_PY).toMatchObject({ context: 320, models: 500, governance: 1750 })
    // Rust context raised to 500, its tripwire to 460, for the media port, the maintainer's Q2 of
    // 10 Dec (amended in M21 T1, ADR 0026 §11; decisions, 10 Dec, "Maintainer: M21 approved").
    expect(SIZE_TARGETS_RS).toMatchObject({
      context: 500,
      models: 720,
      governance: 2300,
      testing: 3800,
    })
    // With the wave-4 tripwires beside them, the maintainer's Q2 of 10 Dec (amended in M19 T1, ADR
    // 0024 §6; decisions, 10 Dec, "Maintainer: M19 approved").
    const wave4 = { a2ui: 600, 'ag-ui': 1700, mcp: 1050, a2a: 750 }
    // And the wave-5 tripwires of both languages, the maintainer's Q3 of 12 Dec (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const wave5 = { fastapi: 200 }
    const rustWave5 = { 'ag-ui': 1900, axum: 280 }
    expect(SIZE_TRIPWIRES_PY).toEqual({
      context: 260,
      models: 430,
      governance: 1550,
      ...wave4,
      ...wave5,
    })
    // With Rust's wave-4 tripwires beside them, the maintainer's Q4 of 11 Dec (amended in M22 T1,
    // ADR 0027 §8; decisions, 11 Dec, "Maintainer: M22 approved").
    const rustWave4 = { mcp: 1450, a2a: 1100 }
    expect(SIZE_TRIPWIRES_RS).toEqual({
      context: 460,
      models: 670,
      governance: 2050,
      ...rustWave4,
      ...rustWave5,
    })

    root = mkdtempSync(join(tmpdir(), 'lugos-size-wave3-'))
    // A TypeScript tree the layout accepts: one package and one API snapshot.
    put('typescript/packages/core/package.json', '{ "name": "@lugos/core", "files": ["dist"] }\n')
    put('typescript/api/core.d.ts', 'export {}\n')
    put('python/context/pyproject.toml', '[project]\nname = "lugos-context"\n')
    put('python/context/src/lugos/context/__init__.py', lines(261, 'x = 1'))
    put('python/models/pyproject.toml', '[project]\nname = "lugos-models"\n')
    put('python/models/src/lugos/models/__init__.py', lines(430, 'x = 1'))
    put('python/extra/pyproject.toml', '[project]\nname = "lugos-extra"\n')
    put('python/extra/src/lugos/extra/__init__.py', lines(3, 'x = 1'))
    put('rust/governance/Cargo.toml', '[package]\nname = "lugos-governance"\n')
    put('rust/governance/src/lib.rs', lines(2051, 'const X: u8 = 1;'))
    put('rust/extra/Cargo.toml', '[package]\nname = "lugos-extra"\n')
    put('rust/extra/src/lib.rs', lines(2, 'const X: u8 = 1;'))

    const expected = [
      'python lugos-context has 261 non-test lines, above its tripwire of 260 (ADR 0021 §9)',
      'python lugos-extra has 3 non-test lines and no size target (ADR 0021 §9)',
      'rust lugos-extra has 2 non-test lines and no size target (ADR 0021 §9)',
      'rust lugos-governance has 2051 non-test lines, above its tripwire of 2050 (ADR 0021 §9)',
    ]
    expect([
      ...languageSizeFailures(await measurePython(root, SIZE_TARGETS_PY), SIZE_TRIPWIRES_PY),
      ...languageSizeFailures(await measureRust(root, SIZE_TARGETS_RS), SIZE_TRIPWIRES_RS),
    ]).toEqual(expected)

    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/report-size.ts')], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(run.status).toBe(1)
    for (const failure of expected) expect(run.stderr).toContain(`size: error: ${failure}`)
    expect(run.stderr).not.toContain('lugos-models has')
  })
})
