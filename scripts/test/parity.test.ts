// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG2: check-parity passes the real maps and fails each planted one, naming the file and the
// rule; tests in `Ports: none` modules are neither counted nor checked (ADR 0018, section 4).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkParity,
  type GuardedEntry,
  type ParityInput,
  readPythonModule,
  readRustModule,
  readTestModules,
  runParityCheck,
  type SuiteFile,
  type TestModule,
} from '../lib/parity.ts'

const root = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const suite: SuiteFile[] = JSON.parse(read('conformance/spec-suite.json')).files
const guarded: GuardedEntry[] = JSON.parse(read('conformance/guarded.json')).entries
const map = read('conformance/parity/python.md')
// The real rows of conformance/divergences.md, as check-parity reads them.
const divergences = [...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \|/gm)].map(
  (match) => match[1] ?? '',
)

const TOOL_LOOP = 'packages/core/test/acceptance/tool-loop.test.ts'
const MODEL_PORT_CASES = 'packages/testing/test/contracts/model-port-cases.test.ts'
const RUN_STORE_USAGE = 'packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts'
const CANCELLATION = 'packages/core/test/acceptance/cancellation.test.ts'

// The real map counts what the Python tests port, so the planted modules join them.
const pythonModules = await readTestModules(root, 'python')
const check = ({
  modules = [],
  base = pythonModules,
  ...overrides
}: Partial<ParityInput> & { base?: readonly TestModule[] }) =>
  checkParity({
    mapPath: 'conformance/parity/python.md',
    map,
    suite,
    modules: [...base, ...modules],
    guarded,
    divergences,
    status: 'approved',
    ...overrides,
  })
const rowOf = (text: string, file: string) =>
  text.split('\n').find((line) => line.startsWith(`| \`${file}\``)) ?? ''
const replaceRow = (file: string, change: (row: string) => string) =>
  map.replace(rowOf(map, file), change(rowOf(map, file)))
const entriesOf = (file: string) => suite.find((item) => item.path === file)?.entries ?? []
const gap = (title: string, reason: string) => `${JSON.stringify(title)}: ${reason}`
// A file the Python tests port is planted as not yet ported: its modules are left out and its
// row lists every entry as pending, so that a planted map can then omit one of its gaps.
const unportedModules = (file: string) =>
  pythonModules.filter((module) => !module.ports.includes(file))
const pendingRow = (file: string, row: string) => {
  const entries = entriesOf(file)
  const gaps = entries
    .map((entry) => gap(entry.title ?? entry.source ?? '', 'pending T11'))
    .join('<br>')
  return `${row.slice(0, row.indexOf(' | '))} | 0 / ${entries.length} | ${gaps} |`
}
const replacePendingRow = (file: string, change: (row: string) => string) =>
  replaceRow(file, (row) => change(pendingRow(file, row)))

describe('check-parity', () => {
  it('FR-LANG2: given conformance/parity/python.md and rust.md, conformance/guarded.json and planted maps, when check-parity runs, then the real maps pass, each planted map fails naming the file and the rule, and neither implementation test of a Ports: none module is counted or fails', async () => {
    const real = await runParityCheck(root)
    expect(real.err).toEqual([])
    expect(real.exitCode).toBe(0)
    expect(check({})).toEqual([])
    expect(
      checkParity({
        mapPath: 'conformance/parity/rust.md',
        map: read('conformance/parity/rust.md'),
        suite,
        modules: await readTestModules(root, 'rust'),
        guarded,
        divergences,
        status: 'approved',
      }),
    ).toEqual([])

    const each = entriesOf(MODEL_PORT_CASES).find((entry) => entry.kind === 'each')?.title ?? ''
    const contractCase =
      entriesOf(RUN_STORE_USAGE).find((entry) => entry.kind === 'contract')?.title ?? ''
    const firstLoop = entriesOf(TOOL_LOOP)[0]?.title ?? ''
    const x1 = guarded.find((entry) => entry.file === CANCELLATION)?.title ?? ''
    const promise = guarded.find((entry) => entry.file === TOOL_LOOP)?.title ?? ''
    const extra = '| `packages/core/test/acceptance/no-such.test.ts` | 0 / 0 | — |'
    // Each file planted as not yet ported passes as such, before one of its gaps is omitted.
    for (const file of [MODEL_PORT_CASES, RUN_STORE_USAGE, TOOL_LOOP, CANCELLATION]) {
      const pending = replacePendingRow(file, (row) => row)
      expect(check({ map: pending, base: unportedModules(file) }), file).toEqual([])
    }
    const planted: [string, string, RegExp, (readonly TestModule[])?][] = [
      [
        'missing row',
        map.replace(`${rowOf(map, TOOL_LOOP)}\n`, ''),
        /tool-loop\.test\.ts: missing row/,
      ],
      [
        'duplicated row',
        map.replace(rowOf(map, TOOL_LOOP), `${rowOf(map, TOOL_LOOP)}\n${rowOf(map, TOOL_LOOP)}`),
        /tool-loop\.test\.ts: duplicated row/,
      ],
      [
        'row naming no file',
        map.replace(rowOf(map, TOOL_LOOP), `${rowOf(map, TOOL_LOOP)}\n${extra}`),
        /no-such\.test\.ts: names no file of the spec suite/,
      ],
      [
        'wrong ported',
        replacePendingRow(TOOL_LOOP, (row) => row.replace('| 0 / 5 |', '| 1 / 5 |')),
        /tool-loop\.test\.ts: ported reads 1, the tests carry 0/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'wrong total',
        replacePendingRow(TOOL_LOOP, (row) => row.replace('| 0 / 5 |', '| 0 / 4 |')),
        /tool-loop\.test\.ts: total reads 4, the spec suite lists 5/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'unported entry missing from the gaps',
        replacePendingRow(TOOL_LOOP, (row) =>
          row.replace(`${gap(firstLoop, 'pending T11')}<br>`, ''),
        ),
        /tool-loop\.test\.ts: ".*" is not ported and missing from the gaps/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'unported entry listed twice',
        replacePendingRow(TOOL_LOOP, (row) =>
          row.replace(
            gap(firstLoop, 'pending T11'),
            `${gap(firstLoop, 'pending T11')}<br>${gap(firstLoop, 'pending T11')}`,
          ),
        ),
        /tool-loop\.test\.ts: ".*" is listed in the gaps more than it is unported/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'an each entry omitted',
        replacePendingRow(MODEL_PORT_CASES, (row) =>
          row.replace(`<br>${gap(each, 'pending T11')}`, ''),
        ),
        /model-port-cases\.test\.ts: "fails the ordering case on %s" is not ported/,
        unportedModules(MODEL_PORT_CASES),
      ],
      [
        'one case of the run-store contract omitted',
        replacePendingRow(RUN_STORE_USAGE, (row) =>
          row.replace(`<br>${gap(contractCase, 'pending T11')}`, ''),
        ),
        /check-a-run-store-with-the-contract\.test\.ts: "create: .*" is not ported/,
        unportedModules(RUN_STORE_USAGE),
      ],
      [
        'a gap reason outside the closed set',
        replacePendingRow(TOOL_LOOP, (row) => row.replace('pending T11', 'later')),
        /tool-loop\.test\.ts: gap reason "later" is not ts-only/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'a divergence naming no row',
        replacePendingRow(TOOL_LOOP, (row) =>
          row.replace(`${gap(firstLoop, 'pending T11')}`, gap(firstLoop, 'divergence D-999')),
        ),
        /tool-loop\.test\.ts: D-999 names no row of conformance\/divergences\.md/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'a ts-only gap on a guarded entry',
        replacePendingRow(TOOL_LOOP, (row) =>
          row.replace(gap(promise, 'pending T11'), gap(promise, 'ts-only: a type-level test')),
        ),
        /tool-loop\.test\.ts: "FR-T4: .*" is a guarded entry/,
        unportedModules(TOOL_LOOP),
      ],
      [
        'a divergence on an FR-X1 entry',
        replacePendingRow(CANCELLATION, (row) =>
          row.replace(gap(x1, 'pending T11'), gap(x1, 'divergence D-1')),
        ),
        /cancellation\.test\.ts: "FR-X1: .*" is a guarded entry/,
        unportedModules(CANCELLATION),
      ],
    ]
    for (const [name, text, rule, base] of planted) {
      expect(text, name).not.toBe(map)
      const problems = check({ map: text, ...(base ? { base } : {}) })
      expect(
        problems.some((problem) => problem.startsWith('conformance/parity/python.md')),
        name,
      ).toBe(true)
      expect(
        problems.some((problem) => rule.test(problem)),
        `${name}: ${problems.join('\n')}`,
      ).toBe(true)
    }

    // Once every port is done the real maps hold no pending gap, so the exit rule is planted.
    expect(check({ status: 'in exit (2026-12-20)' })).toEqual([])
    const inExit = check({
      map: replacePendingRow(TOOL_LOOP, (row) => row),
      base: unportedModules(TOOL_LOOP),
      status: 'in exit (2026-12-20)',
    })
    expect(
      inExit.some((problem) => /is pending while the milestone is in exit/.test(problem)),
    ).toBe(true)

    const strayPython = readPythonModule(
      'python/core/tests/acceptance/test_tool_loop.py',
      [
        `# Ports: ${TOOL_LOOP}`,
        'class ToolLoop(OfflineTestCase):',
        '    def test_stray(self) -> None:',
        '        """given a title the spec suite does not list"""',
      ].join('\n'),
    )
    expect(check({ modules: [strayPython] })).toEqual([
      `python/core/tests/acceptance/test_tool_loop.py: test_stray carries "given a title the spec suite does not list", which the spec suite does not list for ${TOOL_LOOP}`,
    ])
    const strayRust = readRustModule(
      'rust/core/tests/acceptance_tool_loop.rs',
      [
        `//! Ports: ${TOOL_LOOP}`,
        '',
        '/// given a title the spec suite does not list',
        '#[test]',
        'fn stray() {}',
      ].join('\n'),
    )
    expect(check({ modules: [strayRust] })[0]).toMatch(/acceptance_tool_loop\.rs: stray carries/)

    const implementation: TestModule[] = [
      readPythonModule(
        'python/core/tests/test_converters.py',
        [
          '# Ports: none',
          'class Converters(OfflineTestCase):',
          '    def test_round_trip(self) -> None:',
          '        """FR-LANG8: given every wire case, when parsed and written back, then each is unchanged"""',
          '    def test_helper(self) -> None:',
          '        """parses an SSE line split in two"""',
        ].join('\n'),
      ),
      readRustModule(
        'rust/core/tests/conformance_wire.rs',
        [
          '//! Ports: none',
          '/// FR-LANG20: given every wire case, when deserialized and serialized, then each is unchanged',
          '#[test]',
          'fn wire() {}',
          '/// joins a base URL and a path',
          '#[test]',
          'fn join() {}',
        ].join('\n'),
      ),
    ]
    expect(implementation.map((module) => module.tests.length)).toEqual([2, 2])
    expect(check({ modules: implementation })).toEqual([])
  })

  it('counts a ported entry from a Python docstring or a Rust doc comment wrapped over lines, and a carried title once per occurrence in the suite', () => {
    const title = entriesOf(TOOL_LOOP)[1]?.title ?? ''
    const words = title.split(' ')
    const half = Math.floor(words.length / 2)
    const ported = replaceRow(TOOL_LOOP, (row) =>
      row.replace('| 0 / 5 |', '| 1 / 5 |').replace(`<br>${gap(title, 'pending T11')}`, ''),
    )
    const python = readPythonModule(
      'python/core/tests/acceptance/test_tool_loop.py',
      [
        `# Ports: ${TOOL_LOOP}`,
        'class ToolLoop(OfflineAsyncTestCase):',
        '    async def test_untrusted(self) -> None:',
        `        """${words.slice(0, half).join(' ')}`,
        `        ${words.slice(half).join(' ')}`,
        '',
        '        More words that are not the title.',
        '        """',
      ].join('\n'),
    )
    expect(python.tests[0]?.title).toBe(title)
    expect(check({ map: ported, modules: [python] })).toEqual([])
    const rust = readRustModule(
      'rust/core/tests/acceptance_tool_loop.rs',
      [
        `//! Ports: ${TOOL_LOOP}`,
        `/// ${words.slice(0, half).join(' ')}`,
        `/// ${words.slice(half).join(' ')}`,
        '#[test]',
        '#[should_panic]',
        'fn untrusted() {}',
      ].join('\n'),
    )
    expect(rust.tests[0]?.title).toBe(title)
    expect(check({ map: ported, modules: [rust] })).toEqual([])
  })

  it('reads a package outside M15 as one row with the gap "*": out-of-scope, and every testing row with its wave', async () => {
    // The out-of-scope row is the Rust map's: the Python map holds wave 4 row by row (amended in
    // M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved"), and the Rust map holds
    // mcp and a2a row by row, so the row is a2ui's, ag-ui's being M23's
    // (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const rust = read('conformance/parity/rust.md')
    const a2ui = rowOf(rust, 'packages/a2ui')
    expect(a2ui).toMatch(/^\| `packages\/a2ui` \| 0 \/ \d+ \| "\*": out-of-scope \|$/)
    const broken = rust.replace(a2ui, a2ui.replace('out-of-scope', 'pending T11'))
    const rustModules = await readTestModules(root, 'rust')
    expect(
      check({ mapPath: 'conformance/parity/rust.md', map: broken, base: rustModules }),
    ).toEqual([expect.stringMatching(/packages\/a2ui: a package outside M15 has the one gap/)])
    const untagged = map.replace(`\`${RUN_STORE_USAGE}\` wave 1`, `\`${RUN_STORE_USAGE}\``)
    expect(check({ map: untagged })).toEqual([
      expect.stringMatching(
        /check-a-run-store-with-the-contract\.test\.ts: a testing row is tagged/,
      ),
    ])
  })
})
