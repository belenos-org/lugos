// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE3 (plan.md, M10): the fault runner plants each fault of a catalogue alone, rebuilds,
// runs the tests, reports which tests failed, and leaves the sources as they were.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type Fault,
  lostFaults,
  parseFailures,
  parseTests,
  restoreAndRebuild,
  runFaults,
  validateCatalogue,
} from '../lib/faults.ts'

describe('the fault runner', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const source =
    'export const add = (a: number, b: number) => a + b\nexport const sub = (a: number, b: number) => a - b\n'
  const fixture = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-faults-'))
    mkdirSync(join(root, 'packages/demo/src'), { recursive: true })
    writeFileSync(join(root, 'packages/demo/src/math.ts'), source)
  }
  const fault = (id: string, find: string, replace: string): Fault => ({
    id,
    file: 'packages/demo/src/math.ts',
    find,
    replace,
    guarantee: `${id} breaks the arithmetic`,
  })

  it('FR-USE3: given a catalogue with a fault the tests catch and one they miss, when the runner runs, then it reports each with the failing tests, rebuilds after each plant and after the run, and restores the source', () => {
    fixture()
    const builds: string[] = []
    const result = runFaults({
      root,
      faults: [fault('add-minus', 'a + b', 'a - b'), fault('sub-plus', 'a - b', 'a + b')],
      build: () => {
        builds.push(readFileSync(join(root, 'packages/demo/src/math.ts'), 'utf8'))
        return { ok: true }
      },
      // The suite tests add only: it fails when add subtracts.
      test: () => {
        const text = readFileSync(join(root, 'packages/demo/src/math.ts'), 'utf8')
        return text.includes('add = (a: number, b: number) => a - b')
          ? { status: 1, failures: ['math > adds two numbers'] }
          : { status: 0, failures: [] }
      },
    })
    expect(result.rebuilt).toBe(true)
    expect(result.reports).toEqual([
      {
        id: 'add-minus',
        guarantee: 'add-minus breaks the arithmetic',
        outcome: 'caught',
        failures: ['math > adds two numbers'],
      },
      {
        id: 'sub-plus',
        guarantee: 'sub-plus breaks the arithmetic',
        outcome: 'survived',
        failures: [],
      },
    ])
    expect(builds).toHaveLength(3)
    expect(builds[2]).toBe(source)
    expect(readFileSync(join(root, 'packages/demo/src/math.ts'), 'utf8')).toBe(source)
  })

  it('FR-USE3: given a fault whose find text is missing, one whose find text is not unique, and a duplicate id, when the catalogue is validated, then each is refused with its id and reason', () => {
    fixture()
    expect(
      validateCatalogue(root, [
        fault('missing', 'a * b', 'a / b'),
        fault('twice', '(a: number, b: number)', '(a: number)'),
        fault('ok', 'a + b', 'a - b'),
        fault('ok', 'a - b', 'a + b'),
      ]),
    ).toEqual([
      'missing: packages/demo/src/math.ts does not contain its find text',
      'twice: packages/demo/src/math.ts contains its find text 2 times, expected once',
      'ok: the id is used twice',
    ])
  })

  it('reports a fault that does not build, and restores the source even when the test command throws', () => {
    fixture()
    const result = runFaults({
      root,
      faults: [fault('broken', 'a + b', 'a +'), fault('throws', 'a - b', 'a * b')],
      build: () => ({
        ok: !readFileSync(join(root, 'packages/demo/src/math.ts'), 'utf8').includes('a +\n'),
      }),
      test: () => {
        throw new Error('runner died')
      },
    })
    expect(result.reports.map(({ id, outcome }) => `${id}:${outcome}`)).toEqual([
      'broken:build-error',
      'throws:error',
    ])
    expect(readFileSync(join(root, 'packages/demo/src/math.ts'), 'utf8')).toBe(source)
  })

  it('given a final rebuild that fails after the run, when the runner returns, then it reports the rebuild as failed with every fault report, and the source is restored', () => {
    fixture()
    let builds = 0
    const result = runFaults({
      root,
      faults: [fault('add-minus', 'a + b', 'a - b')],
      build: () => {
        builds += 1
        // The plant builds; the final rebuild, the second build, fails.
        return { ok: builds === 1 }
      },
      test: () => ({ status: 1, failures: ['math > adds two numbers'] }),
    })
    expect(builds).toBe(2)
    expect(result.rebuilt).toBe(false)
    expect(result.reports.map(({ id, outcome }) => `${id}:${outcome}`)).toEqual([
      'add-minus:caught',
    ])
    expect(readFileSync(join(root, 'packages/demo/src/math.ts'), 'utf8')).toBe(source)
  })

  it('given a planted source, when an interruption restores the sources, then it writes the originals back before it rebuilds, and returns whether the rebuild succeeded', () => {
    fixture()
    const path = join(root, 'packages/demo/src/math.ts')
    const originals = new Map([['packages/demo/src/math.ts', source]])
    writeFileSync(path, source.replace('a + b', 'a - b'))
    const built: string[] = []
    const rebuild = (ok: boolean) => () => {
      built.push(readFileSync(path, 'utf8'))
      return { ok }
    }
    expect(restoreAndRebuild(root, originals, rebuild(true))).toEqual({ ok: true })
    writeFileSync(path, source.replace('a + b', 'a - b'))
    expect(restoreAndRebuild(root, originals, rebuild(false))).toEqual({ ok: false })
    expect(built).toEqual([source, source])
    expect(readFileSync(path, 'utf8')).toBe(source)
  })

  it('reads the failing test names from bun test output', () => {
    const output = [
      'packages/demo/test/math.test.ts:',
      '(pass) math > subtracts [0.10ms]',
      '(fail) math > adds two numbers [0.21ms]',
      '(fail) usage > Given two numbers, when added, then the sum [1.00ms]',
      '1 pass',
    ].join('\n')
    expect(parseFailures(output)).toEqual([
      'math > adds two numbers',
      'usage > Given two numbers, when added, then the sum',
    ])
  })

  it('names each failing test once, although bun test repeats failures in its summary', () => {
    const output = [
      '(fail) math > adds two numbers [0.21ms]',
      '1 tests failed:',
      '(fail) math > adds two numbers [0.21ms]',
    ].join('\n')
    expect(parseFailures(output)).toEqual(['math > adds two numbers'])
  })

  it('lists every test of a run once, with its file, for the minimality report (FR-USE5)', () => {
    const output = [
      'bun test v1.4.5',
      '',
      'packages/demo/test/usage/add.test.ts:',
      '(pass) add > adds [0.1ms]',
      '(fail) add > carries [0.2ms]',
      '',
      'packages/demo/test/internal/sub.test.ts:',
      '(pass) add > adds [0.1ms]',
      '1 tests failed:',
      '(fail) add > carries [0.2ms]',
    ].join('\n')
    expect(parseTests(output)).toEqual([
      { file: 'packages/demo/test/usage/add.test.ts', name: 'add > adds' },
      { file: 'packages/demo/test/usage/add.test.ts', name: 'add > carries' },
      { file: 'packages/demo/test/internal/sub.test.ts', name: 'add > adds' },
    ])
  })

  it('FR-USE4: given a baseline report and a final report, when they are compared, then every fault caught before and not caught after is named, a fault new to the catalogue is not', () => {
    const report = (outcomes: Record<string, string>) => ({
      reports: Object.entries(outcomes).map(([id, outcome]) => ({ id, outcome })),
    })
    const baseline = report({ kept: 'caught', lost: 'caught', gone: 'caught', weak: 'survived' })
    const final = report({ kept: 'caught', lost: 'survived', weak: 'survived', added: 'caught' })
    expect(lostFaults(baseline, final)).toEqual([
      'gone (missing from the final report)',
      'lost (survived)',
    ])
  })
})
