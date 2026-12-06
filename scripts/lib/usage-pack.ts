// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE6 (plan.md, M10): the usage tests run against the installed archives, as an application
// would run them. installUsage copies every packages/*/test/usage/ file of `sources` into the
// scratch install's usage/ folder, links each third-party package they import (vitest included)
// from the workspace's store, and writes the runner configuration: Bun reads bunfig.toml, Vitest
// on Node reads vitest.config.mjs; both preload the suite-wide denyNetwork of the archive.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { layoutOf, type Root } from './layout.ts'
import { importSpecifiers, tokenize } from './lexer.ts'

const SETUP = `// SPDX-License-Identifier: CECILL-C
// The suite-wide network denial of the usage tests, from the installed @lugos/testing.
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterEach, expect } from 'vitest'

const suite = denyNetwork()
let checked = 0

afterEach(() => {
  const fresh = suite.attempts.slice(checked)
  checked = suite.attempts.length
  expect(fresh, 'network attempts refused by the suite-wide denyNetwork').toEqual([])
})
`

const BUNFIG = `[test]
root = "usage"
preload = ["./usage/setup.ts"]
`

const VITEST = `export default {
  test: { include: ['usage/**/*.test.ts'], setupFiles: ['./usage/setup.ts'] },
}
`

/** The package a bare specifier names: `pkg` or `@scope/pkg`. */
function packageName(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier)
}

function usageFilesOf(sources: string): string[] {
  const files: string[] = []
  const packages = join(sources, 'packages')
  if (!existsSync(packages)) return files
  const visit = (relativePath: string) => {
    for (const entry of readdirSync(join(sources, relativePath), { withFileTypes: true })) {
      const path = `${relativePath}/${entry.name}`
      if (entry.isDirectory()) visit(path)
      else if (/\.[cm]?tsx?$/.test(entry.name)) files.push(path)
    }
  }
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(packages, entry.name, 'test/usage'))) {
      visit(`packages/${entry.name}/test/usage`)
    }
  }
  return files.sort()
}

/** Installs the usage tests of `sources` into the scratch install `target`, linked from `root`. */
export function installUsage(options: { root: Root; sources: Root; target: string }): {
  files: string[]
  linked: string[]
} {
  const { target } = options
  const root = layoutOf(options.root).repository
  const sources = layoutOf(options.sources).typescript
  const usage = join(target, 'usage')
  rmSync(usage, { recursive: true, force: true })
  mkdirSync(usage, { recursive: true })

  const needed = new Map<string, string>([['vitest', 'the runner']])
  const files: string[] = []
  for (const file of usageFilesOf(sources)) {
    const [, pkg, rest] = /^packages\/([^/]+)\/test\/usage\/(.*)$/.exec(file) ?? []
    if (pkg === undefined || rest === undefined) continue
    const destination = join(usage, pkg, rest)
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(join(sources, file), destination)
    files.push(relative(target, destination))
    for (const { specifier } of importSpecifiers(
      tokenize(readFileSync(join(sources, file), 'utf8')),
    )) {
      if (
        specifier.startsWith('.') ||
        specifier.startsWith('node:') ||
        specifier.startsWith('@lugos/')
      ) {
        continue
      }
      const name = packageName(specifier)
      if (!needed.has(name)) needed.set(name, file)
    }
  }

  const linked: string[] = []
  for (const [name, file] of needed) {
    const link = join(target, 'node_modules', name)
    if (existsSync(link)) continue
    const installed = join(root, 'node_modules', name)
    if (!existsSync(installed)) {
      throw new Error(`usage: ${file} imports ${name}, which the workspace does not install`)
    }
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(relative(dirname(link), realpathSync(installed)), link, 'dir')
    linked.push(name)
  }

  writeFileSync(join(usage, 'setup.ts'), SETUP)
  writeFileSync(join(target, 'bunfig.toml'), BUNFIG)
  writeFileSync(join(target, 'vitest.config.mjs'), VITEST)
  return { files, linked: linked.sort() }
}
