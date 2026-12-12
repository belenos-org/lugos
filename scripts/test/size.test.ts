// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D3 and NFR-3: the size report prints packed files, gzip size and non-test lines.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { countCodeLines, formatSizes, measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'

describe('countCodeLines', () => {
  it('skips blank and comment-only lines', () => {
    expect(countCodeLines('\n  \n// a comment\n/**\n * doc\n */\nexport const a = 1\n')).toBe(1)
  })

  it('counts a code line that ends with a comment, or follows a closed block comment', () => {
    expect(countCodeLines('const a = 1 // why\n/* note */ const b = 2\n')).toBe(2)
  })

  it('does not take comment markers inside strings for comments', () => {
    const source =
      'const glob = \'src/**/*.ts\'\nconst url = "http://x"\nconst t = `/*`\nconst c = 1\n'
    expect(countCodeLines(source)).toBe(4)
  })

  it('counts every line of a multi-line template literal', () => {
    expect(countCodeLines('const t = `a\n\nb`\n')).toBe(3)
  })

  it('counts a last line without a newline', () => {
    expect(countCodeLines('export {}')).toBe(1)
  })
})

describe('size report', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  it('holds the NFR-3 targets', () => {
    expect(SIZE_TARGETS).toEqual({
      core: 2650,
      'provider-http': 1750,
      testing: 3200,
      tools: 600,
      rag: 900,
      hitl: 1300,
      evals: 1500,
      'ag-ui': 600,
      a2ui: 400,
      elysia: 400,
      mcp: 400,
      otel: 700,
      a2a: 350,
      models: 400,
      context: 350,
      governance: 1100,
      stores: 1300,
    })
  })

  it('leaves out files excluded by a negated files entry, as npm does', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-size-'))
    put(
      'packages/core/package.json',
      JSON.stringify({ name: '@lugos/core', files: ['dist', '!dist/.tsbuildinfo'] }),
    )
    put('packages/core/dist/index.js', 'export {};\n')
    put('packages/core/dist/.tsbuildinfo', '{}')
    put('packages/core/src/index.ts', 'export {}\n')

    const [core] = await measureWorkspace(root, { core: 2000 })

    expect(core?.files.map((file) => file.path)).toEqual(['dist/index.js', 'package.json'])
  })

  it('FR-D3: given the packages, when check runs, then the size report prints the files, the gzip size and the line count of each package and warns above the targets', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-size-'))
    put(
      'packages/core/package.json',
      JSON.stringify({ name: '@lugos/core', files: ['dist', 'README.md'] }),
    )
    put('packages/core/README.md', '# core\n')
    put('packages/core/dist/index.js', 'export const a = 1;\n')
    put('packages/core/dist/inner/b.d.ts', 'export {};\n')
    put(
      'packages/core/src/index.ts',
      '// header\nexport const a = 1\nexport const b = 2\n\nexport {}\n',
    )
    put('packages/core/src/index.test.ts', 'one\ntwo\nthree\nfour\n')
    put('packages/core/test/a.test.ts', 'one\ntwo\n')
    put('packages/small/package.json', JSON.stringify({ name: '@lugos/small', files: ['dist'] }))
    put('packages/small/dist/index.js', 'export {};\n')
    put('packages/small/src/index.ts', 'export {}\n')

    const sizes = await measureWorkspace(root, { core: 2, small: 800 })
    const { report, warnings } = formatSizes(sizes)
    const text = report.join('\n')

    const core = sizes.find((size) => size.name === '@lugos/core')
    expect(core?.files.map((file) => file.path)).toEqual([
      'README.md',
      'dist/index.js',
      'dist/inner/b.d.ts',
      'package.json',
    ])
    expect(core?.lines).toBe(3)
    expect(core?.gzipBytes).toBeGreaterThan(0)
    expect(text).toContain('@lugos/core')
    expect(text).toContain('dist/inner/b.d.ts')
    expect(text).toMatch(/@lugos\/core: 4 files, \d+ B gzip, 3 non-test lines \(target 2\)/)
    expect(text).toMatch(/@lugos\/small: 2 files, \d+ B gzip, 1 non-test lines \(target 800\)/)
    expect(warnings).toEqual(['@lugos/core has 3 non-test lines, above its target of 2 (NFR-3)'])
  })
})
