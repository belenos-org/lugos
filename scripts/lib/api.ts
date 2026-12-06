// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D1 (ADR 0002, section 10): each package's emitted declarations, concatenated into the
// committed api/<package>.d.ts. Any difference is a public-API change. FR-API1 (ADR 0013,
// section 1): every type an entry point's exports name is exported by that entry point.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listFiles, listPackages } from './dist.ts'
import { layoutOf, type Root } from './layout.ts'
import { entryPointsOf, unreachableTypes } from './reachability.ts'
import { COPYRIGHT_HEADER, SPDX_HEADER } from './spdx.ts'

export type DeclarationFile = { path: string; content: string }
export type ApiDifference = { package: string; reason: string }

const DECLARATION = /\.d\.[cm]?ts$/

/**
 * Concatenates declarations sorted by path, each under a `// <path>` line, after one copyright and
 * SPDX header: the snapshot is a source file, so check-spdx requires both lines.
 */
export function concatDeclarations(files: readonly DeclarationFile[]): string {
  const sections = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(({ path, content }) => {
      const lines = content.replace(/\r\n?/g, '\n').split('\n')
      if (lines[0]?.trimEnd() === COPYRIGHT_HEADER) lines.shift()
      if (lines[0]?.trimEnd() === SPDX_HEADER) lines.shift()
      return `// ${path}\n${lines.join('\n').trimEnd()}`
    })
  return `${[COPYRIGHT_HEADER, SPDX_HEADER, ...sections].join('\n')}\n`
}

async function readDeclarations(distDirectory: string): Promise<DeclarationFile[]> {
  const files: DeclarationFile[] = []
  for (const path of await listFiles(distDirectory)) {
    if (DECLARATION.test(path)) {
      files.push({ path, content: await readFile(join(distDirectory, path), 'utf8') })
    }
  }
  return files
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * Compares each package's API report with `api/<package>.d.ts`, or rewrites the files when
 * `update` is set. Returns one difference per package that fails, sorted by package.
 */
export async function checkApi(at: Root, options: { update: boolean }): Promise<ApiDifference[]> {
  const root = layoutOf(at).typescript
  const differences: ApiDifference[] = []
  const packages = await listPackages(root)
  const apiDirectory = join(root, 'api')
  if (options.update) await mkdir(apiDirectory, { recursive: true })

  for (const name of packages) {
    const snapshot = `api/${name}.d.ts`
    const declarations = await readDeclarations(join(root, 'packages', name, 'dist'))
    if (declarations.length === 0) {
      differences.push({ package: name, reason: 'has no emitted declarations: build it first' })
      continue
    }
    const report = concatDeclarations(declarations)
    const manifest = await readOptional(join(root, 'packages', name, 'package.json'))
    const entries = entryPointsOf(manifest === null ? null : JSON.parse(manifest))
    for (const finding of unreachableTypes(name, declarations, entries)) {
      differences.push({
        package: name,
        reason: `${finding.entry} exports ${finding.declaration}, which names ${finding.type}: export ${finding.type} from ${finding.entry}`,
      })
    }
    if (options.update) {
      await writeFile(join(root, snapshot), report)
      continue
    }
    const committed = await readOptional(join(root, snapshot))
    if (committed === null) {
      differences.push({ package: name, reason: `${snapshot} is missing: run with --update` })
    } else if (committed.replace(/\r\n?/g, '\n') !== report) {
      differences.push({
        package: name,
        reason: `public API differs from ${snapshot}: review it, then run with --update`,
      })
    }
  }

  let snapshots: string[] = []
  try {
    snapshots = (await readdir(apiDirectory)).filter((file) => file.endsWith('.d.ts')).sort()
  } catch {}
  for (const file of snapshots) {
    const name = file.slice(0, -'.d.ts'.length)
    if (packages.includes(name)) continue
    if (options.update) await rm(join(apiDirectory, file))
    else
      differences.push({ package: name, reason: `api/${file} has no package: run with --update` })
  }
  return differences.sort((a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : 0))
}
