// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D2: every `ts` block of a package README is type-checked.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkReadmes, type ExtractedBlock, extractBlocks, mapDiagnostics } from '../lib/readme.ts'

const TSC = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url))

describe('extractBlocks', () => {
  it('keeps ts blocks with their fence line and runnable tag, and ignores other languages', () => {
    const markdown = [
      '# x', //                      1
      '```sh', //                    2
      'bun add x', //                3
      '```', //                      4
      '```ts', //                    5
      'const a = 1', //              6
      '```', //                      7
      '', //                         8
      '```ts runnable', //           9
      'console.log(1)', //           10
      'console.log(2)', //           11
      '```', //                      12
      '```tsx', //                   13
      '<a/>', //                     14
      '```', //                      15
    ].join('\n')

    expect(extractBlocks(markdown)).toEqual([
      { line: 5, runnable: false, code: 'const a = 1\n' },
      { line: 9, runnable: true, code: 'console.log(1)\nconsole.log(2)\n' },
    ])
  })

  it('ignores an unterminated block', () => {
    expect(extractBlocks('```ts\nconst a = 1\n')).toEqual([])
  })
})

describe('mapDiagnostics', () => {
  const block: ExtractedBlock = {
    readme: 'packages/x/README.md',
    line: 20,
    runnable: false,
    code: '',
    file: '/repo/node_modules/.cache/readme-blocks/x-L20.ts',
  }

  it('maps a tsc diagnostic to the README line', () => {
    const output =
      "node_modules/.cache/readme-blocks/x-L20.ts(2,7): error TS2322: Type 'string' is not assignable to type 'number'.\n"
    expect(mapDiagnostics(output, [block])).toEqual([
      {
        readme: 'packages/x/README.md',
        line: 22,
        message: "error TS2322: Type 'string' is not assignable to type 'number'.",
      },
    ])
  })

  it('keeps output it cannot map, so a failure is never silent', () => {
    expect(mapDiagnostics('error TS5083: Cannot read file.\n', [block])).toEqual([
      { readme: '(tsc)', line: 0, message: 'error TS5083: Cannot read file.' },
    ])
  })
})

describe('checkReadmes', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('FR-D2: given a README ts block with a type error, when check runs, then it fails naming the README and the line', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-readme-'))
    const put = (path: string, content: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    put(
      'tsconfig.base.json',
      JSON.stringify({
        compilerOptions: {
          target: 'ES2023',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
        },
      }),
    )
    put(
      'packages/x/README.md',
      "# x\n\n```ts\nconst ok: number = 1\n```\n\n```ts\nconst n: number = 'one'\n```\n",
    )
    put('packages/y/README.md', "# y\n\n```ts\nconst fine: string = 'y'\n```\n")

    const errors = await checkReadmes(root, {
      outDir: join(root, '.cache/readme-blocks'),
      tsc: TSC,
    })

    expect(errors).toHaveLength(1)
    expect(errors[0]?.readme).toBe('packages/x/README.md')
    expect(errors[0]?.line).toBe(8)
    expect(errors[0]?.message).toContain('TS2322')
  }, 60_000)

  it('FR-GD2: given a guide with a planted type error, when check-readme runs, then it fails naming the guide and the block', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-readme-'))
    const put = (path: string, content: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    put(
      'tsconfig.base.json',
      JSON.stringify({ compilerOptions: { strict: true, module: 'ESNext', target: 'ES2023' } }),
    )
    put('packages/x/README.md', "# x\n\n```ts\nconst fine: string = 'x'\n```\n")
    put(
      'docs/guides/x.md',
      "# Guide\n\n```ts runnable\nconst ok: number = 1\n```\n\n```ts\nconst n: number = 'one'\n```\n",
    )

    const errors = await checkReadmes(root, {
      outDir: join(root, '.cache/readme-blocks'),
      tsc: TSC,
    })

    expect(errors).toHaveLength(1)
    expect(errors[0]?.readme).toBe('docs/guides/x.md')
    expect(errors[0]?.line).toBe(8)
    expect(errors[0]?.message).toContain('TS2322')
  }, 60_000)

  it('passes when every block type-checks', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-readme-'))
    mkdirSync(join(root, 'packages/x'), { recursive: true })
    writeFileSync(
      join(root, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { strict: true, module: 'ESNext', target: 'ES2023' } }),
    )
    writeFileSync(join(root, 'packages/x/README.md'), '```ts\nconst a: number = 1\n```\n')

    expect(
      await checkReadmes(root, { outDir: join(root, '.cache/readme-blocks'), tsc: TSC }),
    ).toEqual([])
  }, 60_000)
})
