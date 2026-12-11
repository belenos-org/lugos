// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M10 (plan.md, decisions 2 Dec): in the Node run, every `@lugos/*` entry point resolves to its
// source, so that the usage tests count toward the coverage thresholds measured on `src/`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sourceAliases } from '../lib/aliases.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const repo = (packages: Record<string, { exports: Record<string, string>; src: string[] }>) => {
  const root = mkdtempSync(join(tmpdir(), 'aliases-'))
  dirs.push(root)
  for (const [name, { exports, src }] of Object.entries(packages)) {
    mkdirSync(join(root, 'packages', name, 'src'), { recursive: true })
    const map = Object.fromEntries(
      Object.entries(exports).map(([key, file]) => [key, { types: 'x', default: file }]),
    )
    writeFileSync(
      join(root, 'packages', name, 'package.json'),
      JSON.stringify({ name: `@lugos/${name}`, exports: map }),
    )
    for (const file of src) writeFileSync(join(root, 'packages', name, 'src', file), '')
  }
  return root
}

describe('sourceAliases', () => {
  it('maps each entry point, subpaths included, to its source file, exact match only', () => {
    const root = repo({
      core: { exports: { '.': './dist/index.js' }, src: ['index.ts'] },
      testing: {
        exports: { '.': './dist/index.js', './deny-network': './dist/deny-network.js' },
        src: ['index.ts', 'deny-network.ts'],
      },
    })
    const aliases = sourceAliases(root)
    expect(aliases.map((alias) => [String(alias.find), alias.replacement]).sort()).toEqual(
      [
        ['/^@lugos\\/core$/', join(root, 'packages/core/src/index.ts')],
        ['/^@lugos\\/testing$/', join(root, 'packages/testing/src/index.ts')],
        ['/^@lugos\\/testing\\/deny-network$/', join(root, 'packages/testing/src/deny-network.ts')],
      ].sort(),
    )
    const testing = aliases.find((alias) => alias.find.test('@lugos/testing'))
    expect(testing?.find.test('@lugos/testing/deny-network')).toBe(false)
  })

  it('fails naming the package and the entry point when its source file is missing', () => {
    const root = repo({ rag: { exports: { '.': './dist/index.js' }, src: [] } })
    expect(() => sourceAliases(root)).toThrow(
      '@lugos/rag: entry point "." has no source file packages/rag/src/index.ts',
    )
  })

  it('covers every entry point of every package in this repository', () => {
    const aliases = sourceAliases(process.cwd())
    expect(aliases.some((alias) => alias.find.test('@lugos/core'))).toBe(true)
    expect(aliases.some((alias) => alias.find.test('@lugos/testing/contracts'))).toBe(true)
    expect(aliases.length).toBe(19)
  })
})
