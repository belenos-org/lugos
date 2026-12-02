// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE1 and FR-USE2 (plan.md, M10): every export of every entry point is used by a usage test
// or excluded with a reason, and usage tests import lugos only as an application does.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkUsage } from '../lib/usage.ts'

describe('checkUsage', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  /** A package `@lugos/demo` with two entry points; `.` exports run, Options and helper. */
  const fixture = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-usage-'))
    put(
      'packages/demo/package.json',
      JSON.stringify({
        name: '@lugos/demo',
        exports: {
          '.': { types: './dist/index.d.ts', default: './dist/index.js' },
          './extra': { types: './dist/extra.d.ts', default: './dist/extra.js' },
        },
      }),
    )
    put(
      'api/demo.d.ts',
      [
        '// index.d.ts',
        "export { run, type Options } from './run.ts';",
        'export declare function helper(): void;',
        '// run.d.ts',
        'export type Options = { steps: number };',
        'export declare function run(options: Options): string;',
        '// extra.d.ts',
        'export declare const extra: number;',
        '',
      ].join('\n'),
    )
  }

  it('FR-USE1: given usage tests that use some exports, an exclusion with a reason and an unused export, when the check runs, then it reports each export as used, excluded or missing, and fails naming the missing one', () => {
    fixture()
    put(
      'packages/demo/test/usage/run.test.ts',
      [
        "import { type Options, run } from '@lugos/demo'",
        "import { extra } from '@lugos/demo/extra'",
        "import { it } from 'vitest'",
        "it('runs', () => { const options: Options = { steps: extra }; run(options) })",
        '',
      ].join('\n'),
    )
    put('packages/demo/test/usage/exclusions.json', JSON.stringify({ '.': {}, './extra': {} }))
    let result = checkUsage(root)
    expect(result.coverage).toEqual([
      {
        package: '@lugos/demo',
        entry: '.',
        used: ['Options', 'run'],
        excluded: [],
        missing: ['helper'],
      },
      { package: '@lugos/demo', entry: './extra', used: ['extra'], excluded: [], missing: [] },
    ])
    expect(result.ok).toBe(false)

    put(
      'packages/demo/test/usage/exclusions.json',
      JSON.stringify({ '.': { helper: 'Called by the runtime, never by an application.' } }),
    )
    result = checkUsage(root)
    expect(result.coverage[0]).toEqual({
      package: '@lugos/demo',
      entry: '.',
      used: ['Options', 'run'],
      excluded: [{ name: 'helper', reason: 'Called by the runtime, never by an application.' }],
      missing: [],
    })
    expect(result.ok).toBe(true)
  })

  it('counts an export used by another package usage tests, through a namespace import, but not one that is only imported', () => {
    fixture()
    put(
      'packages/other/test/usage/uses-demo.test.ts',
      [
        "import * as demo from '@lugos/demo'",
        "import { helper } from '@lugos/demo'",
        "import type { Options } from '@lugos/demo'",
        'const options: Options = { steps: 1 }',
        'demo.run(options)',
        '',
      ].join('\n'),
    )
    expect(checkUsage(root).coverage[0]).toMatchObject({
      used: ['Options', 'run'],
      missing: ['helper'],
    })
  })

  it('lists, for each usage file, the exports it uses, for the minimality report (FR-USE5)', () => {
    fixture()
    put(
      'packages/demo/test/usage/run.test.ts',
      [
        "import { type Options, run } from '@lugos/demo'",
        "import { extra } from '@lugos/demo/extra'",
        'run({ steps: extra } satisfies Options)',
        '',
      ].join('\n'),
    )
    put(
      'packages/other/test/usage/helper.test.ts',
      "import { helper } from '@lugos/demo'\nhelper()\n",
    )
    expect(checkUsage(root).files).toEqual([
      {
        file: 'packages/demo/test/usage/run.test.ts',
        uses: ['@lugos/demo Options', '@lugos/demo run', '@lugos/demo/extra extra'],
      },
      { file: 'packages/other/test/usage/helper.test.ts', uses: ['@lugos/demo helper'] },
    ])
  })

  it('FR-USE2: given usage tests with a relative import, a src path and a non-entry @lugos path, when the check runs, then it fails naming the file, the line and the import', () => {
    fixture()
    put(
      'packages/demo/test/usage/bad.test.ts',
      [
        "import { run } from '@lugos/demo'",
        "import { helper } from '../../src/index.ts'",
        "import { extra } from '@lugos/demo/dist/extra.js'",
        "import { other } from './fixture.ts'",
        'run({ steps: 1 }); helper(); extra; other',
        '',
      ].join('\n'),
    )
    const result = checkUsage(root)
    expect(result.violations).toEqual([
      { file: 'packages/demo/test/usage/bad.test.ts', line: 2, import: '../../src/index.ts' },
      {
        file: 'packages/demo/test/usage/bad.test.ts',
        line: 3,
        import: '@lugos/demo/dist/extra.js',
      },
      { file: 'packages/demo/test/usage/bad.test.ts', line: 4, import: './fixture.ts' },
    ])
    expect(result.ok).toBe(false)
  })

  it('FR-USE2: given a usage test that reaches a src path and a relative module through a dynamic import, when the check runs, then it fails naming each, while a dynamic import of an entry point is allowed and counts the names used through its namespace', () => {
    fixture()
    put(
      'packages/demo/test/usage/dynamic.test.ts',
      [
        "const demo = await import('@lugos/demo')",
        "const { helper } = await import('../../src/index.ts')",
        "const other = await import('./fixture.ts')",
        'demo.run({ steps: 1 }); helper(); other',
        '',
      ].join('\n'),
    )
    const result = checkUsage(root)
    expect(result.violations).toEqual([
      { file: 'packages/demo/test/usage/dynamic.test.ts', line: 2, import: '../../src/index.ts' },
      { file: 'packages/demo/test/usage/dynamic.test.ts', line: 3, import: './fixture.ts' },
    ])
    expect(result.coverage[0]).toMatchObject({ used: ['run'] })
    expect(result.ok).toBe(false)
  })

  it('FR-USE2: given a usage test that re-exports a src path with export * and a relative module with a named re-export, when the check runs, then it fails naming each, while a local export is not an import', () => {
    fixture()
    put(
      'packages/demo/test/usage/reexport.test.ts',
      [
        "import { run } from '@lugos/demo'",
        "export * from '../../src/index.ts'",
        "export { other, type Shape as Other } from './fixture.ts'",
        'export const steps = 1',
        'export { steps as count }',
        "export * as demo from '@lugos/demo'",
        'run({ steps })',
        '',
      ].join('\n'),
    )
    const result = checkUsage(root)
    expect(result.violations).toEqual([
      { file: 'packages/demo/test/usage/reexport.test.ts', line: 2, import: '../../src/index.ts' },
      { file: 'packages/demo/test/usage/reexport.test.ts', line: 3, import: './fixture.ts' },
    ])
    expect(result.coverage[0]).toMatchObject({ used: ['run'] })
    expect(result.ok).toBe(false)
  })
})
