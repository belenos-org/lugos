// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M10 (plan.md, decisions 2 Dec): the Node run resolves every `@lugos/*` entry point to its
// source, so that the usage tests, which import lugos as an application does, count toward the
// coverage thresholds measured on `src/`. Bun still loads `dist/`, and the `pack` stage runs the
// same usage tests against the installed archives (FR-USE6).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { layoutOf, type Root } from './layout.ts'

export type SourceAlias = { find: RegExp; replacement: string }

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/** One exact-match alias per entry point of every package, to its `src/` file. */
export function sourceAliases(at: Root): SourceAlias[] {
  const root = layoutOf(at).typescript
  const aliases: SourceAlias[] = []
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    const manifest = join(root, 'packages', entry.name, 'package.json')
    if (!entry.isDirectory() || !existsSync(manifest)) continue
    const { name, exports } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      name: string
      exports: Record<string, string | { default: string }>
    }
    for (const [key, target] of Object.entries(exports)) {
      const file = typeof target === 'string' ? target : target.default
      const source = `packages/${entry.name}/${file.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts')}`
      if (!existsSync(join(root, source))) {
        throw new Error(`${name}: entry point "${key}" has no source file ${source}`)
      }
      const specifier = key === '.' ? name : `${name}/${key.replace(/^\.\//, '')}`
      aliases.push({ find: new RegExp(`^${literal(specifier)}$`), replacement: join(root, source) })
    }
  }
  return aliases
}
