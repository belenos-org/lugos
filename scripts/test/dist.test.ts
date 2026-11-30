// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-fxs.16: every emitted JS and declaration file keeps the CeCILL-C SPDX header.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkDist, listDistFiles, stampDist, withSpdxHeader } from '../lib/dist.ts'

const HEADER = '// SPDX-License-Identifier: CECILL-C'

describe('withSpdxHeader', () => {
  it('prepends the header to a file without it', () => {
    expect(withSpdxHeader('export declare const a = 1;\n')).toBe(
      `${HEADER}\nexport declare const a = 1;\n`,
    )
  })

  it('leaves a file that already starts with the header unchanged', () => {
    const content = `${HEADER}\nexport const a = 1;\n`
    expect(withSpdxHeader(content)).toBe(content)
  })

  it('keeps a shebang on the first line', () => {
    expect(withSpdxHeader('#!/usr/bin/env node\nrun();\n')).toBe(
      `#!/usr/bin/env node\n${HEADER}\nrun();\n`,
    )
  })
})

describe('dist files', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  it('lists JS and declaration files of every package dist, without maps or build info', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-dist-'))
    put('packages/x/dist/index.js', 'x\n')
    put('packages/x/dist/index.d.ts', 'x\n')
    put('packages/x/dist/index.js.map', '{}\n')
    put('packages/x/dist/.tsbuildinfo', '{}\n')
    put('packages/x/dist/sub/a.d.mts', 'x\n')
    put('packages/x/src/index.ts', 'x\n')

    expect(await listDistFiles(root)).toEqual([
      'packages/x/dist/index.d.ts',
      'packages/x/dist/index.js',
      'packages/x/dist/sub/a.d.mts',
    ])
  })

  it('lugos-fxs.16: given a built package whose declarations lack the SPDX header, when the build stamps dist, then every JS and declaration file starts with it and the check names a file that does not', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-dist-'))
    put('packages/x/dist/index.js', `${HEADER}\nexport const a = 1;\n`)
    put('packages/x/dist/index.d.ts', 'export declare const a = 1;\n')
    put('packages/x/dist/sub/b.d.ts', 'export {};\n')
    put('packages/x/dist/index.js.map', '{"version":3}')

    expect(await stampDist(root)).toEqual([
      'packages/x/dist/index.d.ts',
      'packages/x/dist/sub/b.d.ts',
    ])
    expect(await checkDist(root)).toEqual([])
    for (const file of ['index.js', 'index.d.ts', 'sub/b.d.ts']) {
      expect(readFileSync(join(root, 'packages/x/dist', file), 'utf8').split('\n')[0]).toBe(HEADER)
    }
    expect(readFileSync(join(root, 'packages/x/dist/index.js.map'), 'utf8')).toBe('{"version":3}')

    put('packages/x/dist/late.d.ts', 'export {};\n')
    expect((await checkDist(root)).map((violation) => violation.path)).toEqual([
      'packages/x/dist/late.d.ts',
    ])
  })
})
