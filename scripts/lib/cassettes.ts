// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-K5 (ADR 0002, section 9): committed cassettes, packages/*/test/cassettes/**/*.json and, since
// ADR 0006 (section 11), examples/**/cassettes/**/*.json, must hold no key-like string. The
// patterns are the ones the recorder redacts.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { findKeyLike } from '../../typescript/packages/testing/src/index.ts'
import { layoutOf, type Root } from './layout.ts'

/** A cassette with key-like strings, and the 1-based lines where they are. Values are not reported. */
export type CassetteViolation = { path: string; lines: number[] }

async function jsonFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) return jsonFiles(path)
      return Promise.resolve(entry.name.endsWith('.json') ? [path] : [])
    }),
  )
  return nested.flat()
}

/** The JSON files of every `cassettes` folder under `directory`, dependencies excluded. */
async function nestedCassettes(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name)
      if (!entry.isDirectory() || entry.name === 'node_modules') return Promise.resolve([])
      return entry.name === 'cassettes' ? jsonFiles(path) : nestedCassettes(path)
    }),
  )
  return nested.flat()
}

/** Scans every cassette under `root` and returns those that contain a key-like string. */
export async function checkCassettes(at: Root): Promise<CassetteViolation[]> {
  const root = layoutOf(at).typescript
  const packages = await readdir(join(root, 'packages')).catch((): string[] => [])
  const files = (
    await Promise.all([
      ...packages.map((name) => jsonFiles(join(root, 'packages', name, 'test', 'cassettes'))),
      nestedCassettes(join(root, 'examples')),
    ])
  )
    .flat()
    .sort()
  const violations: CassetteViolation[] = []
  for (const file of files) {
    const lines = (await readFile(file, 'utf8'))
      .split('\n')
      .flatMap((line, index) => (findKeyLike(line).length > 0 ? [index + 1] : []))
    if (lines.length > 0)
      violations.push({ path: relative(root, file).split(sep).join('/'), lines })
  }
  return violations
}
