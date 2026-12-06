// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-fxs.16: tsc keeps the SPDX header in emitted JS but drops it from declarations,
// so the build stamps every emitted JS and declaration file, and a check proves it.
import type { Dirent } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { layoutOf, type Root } from './layout.ts'
import { checkSourceHeader, SPDX_HEADER, type SpdxViolation } from './spdx.ts'

/** Emitted JS and declaration files; source maps and build info are JSON and carry no header. */
const EMITTED_FILE = /\.(?:[cm]?js|d\.[cm]?ts)$/

/** Returns `content` with the SPDX header on its first line, after a shebang if there is one. */
export function withSpdxHeader(content: string): string {
  if (checkSourceHeader('', content) === null) return content
  if (content.startsWith('#!')) {
    const end = content.indexOf('\n')
    if (end === -1) return `${content}\n${SPDX_HEADER}\n`
    return `${content.slice(0, end + 1)}${SPDX_HEADER}\n${content.slice(end + 1)}`
  }
  return `${SPDX_HEADER}\n${content}`
}

/** Lists the files under `directory` as sorted `/`-separated relative paths; none if it is absent. */
export async function listFiles(directory: string): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return []
  }
  const files: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const inner = await listFiles(join(directory, entry.name))
      files.push(...inner.map((path) => `${entry.name}/${path}`))
    } else if (entry.isFile()) files.push(entry.name)
  }
  return files.sort()
}

/** Lists the package directory names under `root/packages`, sorted. */
export async function listPackages(at: Root): Promise<string[]> {
  const root = layoutOf(at).typescript
  try {
    const entries = await readdir(join(root, 'packages'), { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** Lists the emitted JS and declaration files under `packages/*\/dist`, relative to `root`, sorted. */
export async function listDistFiles(at: Root): Promise<string[]> {
  const root = layoutOf(at).typescript
  const files: string[] = []
  for (const name of await listPackages(root)) {
    for (const path of await listFiles(join(root, 'packages', name, 'dist'))) {
      if (EMITTED_FILE.test(path)) files.push(`packages/${name}/dist/${path}`)
    }
  }
  return files
}

/** Prepends the SPDX header to every emitted file lacking it; returns the stamped paths. */
export async function stampDist(at: Root): Promise<string[]> {
  const root = layoutOf(at).typescript
  const stamped: string[] = []
  for (const path of await listDistFiles(root)) {
    const content = await readFile(join(root, path), 'utf8')
    const updated = withSpdxHeader(content)
    if (updated === content) continue
    await writeFile(join(root, path), updated)
    stamped.push(path)
  }
  return stamped
}

/** Names every emitted JS or declaration file that does not start with the SPDX header. */
export async function checkDist(at: Root): Promise<SpdxViolation[]> {
  const root = layoutOf(at).typescript
  const violations: SpdxViolation[] = []
  for (const path of await listDistFiles(root)) {
    const violation = checkSourceHeader(path, await readFile(join(root, path), 'utf8'))
    if (violation) violations.push(violation)
  }
  return violations
}
