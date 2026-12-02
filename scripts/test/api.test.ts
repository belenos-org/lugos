// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D1: each package's emitted declarations are snapshotted in api/<package>.d.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkApi, concatDeclarations } from '../lib/api.ts'

const HEADER = '// SPDX-License-Identifier: CECILL-C'
const COPYRIGHT = '// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors'

describe('concatDeclarations', () => {
  it('sorts the files, labels each one and starts with the copyright and SPDX headers', () => {
    expect(
      concatDeclarations([
        { path: 'sub/b.d.ts', content: 'export declare const b: 2;\n' },
        { path: 'index.d.ts', content: 'export * from "./sub/b.js";\n' },
      ]),
    ).toBe(
      [
        COPYRIGHT,
        HEADER,
        '// index.d.ts',
        'export * from "./sub/b.js";',
        '// sub/b.d.ts',
        'export declare const b: 2;',
        '',
      ].join('\n'),
    )
  })

  it('drops each file header and normalises newlines', () => {
    expect(
      concatDeclarations([{ path: 'index.d.ts', content: `${HEADER}\r\nexport {};\r\n\r\n` }]),
    ).toBe(`${COPYRIGHT}\n${HEADER}\n// index.d.ts\nexport {};\n`)
  })

  it('drops a file header that starts with the copyright line', () => {
    expect(
      concatDeclarations([
        { path: 'index.d.ts', content: `${COPYRIGHT}\n${HEADER}\nexport {};\n` },
      ]),
    ).toBe(`${COPYRIGHT}\n${HEADER}\n// index.d.ts\nexport {};\n`)
  })
})

describe('checkApi', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const fixture = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-api-'))
    put('packages/alpha/dist/index.d.ts', 'export declare const a: number;\n')
    put('packages/alpha/dist/index.js', 'export const a = 1;\n')
    put('packages/beta/dist/index.d.ts', 'export declare const b: string;\n')
  }

  it('FR-D1: given the committed API snapshot, when an exported type changes without --update, then the check fails naming the package and --update regenerates the file', async () => {
    fixture()
    expect(await checkApi(root, { update: true })).toEqual([])
    expect(await checkApi(root, { update: false })).toEqual([])

    put('packages/alpha/dist/index.d.ts', 'export declare const a: string;\n')
    const differences = await checkApi(root, { update: false })
    expect(differences.map((difference) => difference.package)).toEqual(['alpha'])
    expect(differences[0]?.reason).toContain('api/alpha.d.ts')

    expect(await checkApi(root, { update: true })).toEqual([])
    expect(await checkApi(root, { update: false })).toEqual([])
    expect(readFileSync(join(root, 'api/alpha.d.ts'), 'utf8')).toBe(
      `${COPYRIGHT}\n${HEADER}\n// index.d.ts\nexport declare const a: string;\n`,
    )
  })

  it('reports a missing snapshot, an unbuilt package and a snapshot without a package', async () => {
    fixture()
    put('packages/gamma/src/index.ts', 'export {}\n')
    put('api/old.d.ts', `${HEADER}\n`)

    const differences = await checkApi(root, { update: false })

    expect(differences.map((difference) => difference.package)).toEqual([
      'alpha',
      'beta',
      'gamma',
      'old',
    ])
    expect(existsSync(join(root, 'api/alpha.d.ts'))).toBe(false)
  })

  it('FR-API1: given a package whose exported function takes a type its entry point does not export, when check-api runs, then it fails naming the package, the declaration and the type, even with an updated snapshot', async () => {
    fixture()
    put(
      'packages/alpha/package.json',
      JSON.stringify({ exports: { '.': { types: './dist/index.d.ts' } } }),
    )
    put('packages/alpha/dist/index.d.ts', "export { open } from './desk.js';\n")
    put(
      'packages/alpha/dist/desk.d.ts',
      'type DeskOptions = { readonly clock: number };\nexport declare function open(options: DeskOptions): void;\n',
    )

    const differences = await checkApi(root, { update: true })

    expect(differences).toEqual([
      {
        package: 'alpha',
        reason:
          'index.d.ts exports open, which names DeskOptions: export DeskOptions from index.d.ts',
      },
    ])
  })
})
