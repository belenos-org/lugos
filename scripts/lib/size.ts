// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D3 (ADR 0002, section 10): each package's packed files, gzip size and non-test lines,
// with a warning above the NFR-3 targets. Reads the disk only: no pack, no network.
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { listFiles, listPackages } from './dist.ts'
import { layoutOf, type Root } from './layout.ts'

export type PackedFile = { path: string; bytes: number }
export type PackageSize = {
  name: string
  directory: string
  files: readonly PackedFile[]
  gzipBytes: number
  lines: number
  target: number | null
}

/** NFR-3: non-test line targets, by package directory. */
export const SIZE_TARGETS: Readonly<Record<string, number>> = {
  // 2,650 is approved (decisions, 12 Dec, "Maintainer: M24 sizes of testing and core"); it enters here
  // with the first core file the pin window lists (M24 T4), since FR-LANG0 compares it with the pin.
  core: 2420,
  'provider-http': 1750,
  // Raised from 2,350 for the run-handle contract, the maintainer's answer of 11 Dec (ADR 0028 §4; decisions, 11 Dec, "Maintainer: lugos-9tm.16 testing size (ADR 0028 §4)"),
  // then from 2,500 for the `RecordStorage` contract (decisions, 12 Dec, "Maintainer: M24 sizes of testing and core").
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
  // ADR 0030 Q6, set again after M24 T3.
  stores: 700,
}

const SOURCE = /\.[cm]?tsx?$/
const TEST_SOURCE = /\.(?:test|spec)\.[cm]?tsx?$/
/** Whether a file of a package's `src/` counts toward its non-test lines. */
export const isCountedSource = (path: string): boolean =>
  SOURCE.test(path) && !TEST_SOURCE.test(path)
/** Files npm never packs, whatever `files` says. */
const NEVER_PACKED = /(?:^|\/)(?:node_modules|\.git|\.DS_Store|\.npmrc|npm-debug\.log)(?:\/|$)/

/**
 * Counts the lines holding code: blank and comment-only lines are skipped. Strings and template
 * literals count as code, blank lines inside a template too, so comment markers inside them are not comments. Regular-expression
 * literals and `${}` nesting inside templates are not parsed.
 */
export function countCodeLines(source: string): number {
  let count = 0
  let hasCode = false
  let state: 'code' | 'line' | 'block' | "'" | '"' | '`' = 'code'
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '\n') {
      if (hasCode || state === '`') count++
      hasCode = false
      if (state === 'line') state = 'code'
      continue
    }
    if (state === 'line') continue
    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code'
        index++
      }
      continue
    }
    if (state !== 'code') {
      hasCode = true
      if (char === '\\' && next !== '\n') index++
      else if (char === state) state = 'code'
      continue
    }
    if (char === '/' && next === '/') {
      state = 'line'
      index++
    } else if (char === '/' && next === '*') {
      state = 'block'
      index++
    } else if (char === "'" || char === '"' || char === '`') {
      state = char
      hasCode = true
    } else if (char !== undefined && char.trim() !== '') {
      hasCode = true
    }
  }
  return hasCode ? count + 1 : count
}

async function packedPaths(packageDirectory: string, files: readonly string[]): Promise<string[]> {
  const paths = new Set<string>(['package.json'])
  const normalise = (entry: string): string => entry.replace(/^\.\//, '').replace(/\/$/, '')
  const excluded = new Set(
    files.filter((entry) => entry.startsWith('!')).map((entry) => normalise(entry.slice(1))),
  )
  for (const entry of files.filter((candidate) => !candidate.startsWith('!'))) {
    const relative = normalise(entry)
    const info = await stat(join(packageDirectory, relative)).catch(() => null)
    if (info?.isFile()) paths.add(relative)
    else if (info?.isDirectory()) {
      for (const path of await listFiles(join(packageDirectory, relative))) {
        paths.add(`${relative}/${path}`)
      }
    }
  }
  return [...paths].filter((path) => !NEVER_PACKED.test(path) && !excluded.has(path)).sort()
}

async function measurePackage(
  root: string,
  directory: string,
  target: number | null,
): Promise<PackageSize> {
  const packageDirectory = join(root, 'packages', directory)
  const manifest: unknown = JSON.parse(
    await readFile(join(packageDirectory, 'package.json'), 'utf8'),
  )
  const name =
    typeof manifest === 'object' && manifest !== null && 'name' in manifest
      ? String(manifest.name)
      : directory
  const declared =
    typeof manifest === 'object' && manifest !== null && 'files' in manifest
      ? manifest.files
      : undefined
  const files = Array.isArray(declared) ? declared.map(String) : []

  const contents: Buffer[] = []
  const packed: PackedFile[] = []
  for (const path of await packedPaths(packageDirectory, files)) {
    const content = await readFile(join(packageDirectory, path))
    contents.push(content)
    packed.push({ path, bytes: content.length })
  }

  let lines = 0
  for (const path of await listFiles(join(packageDirectory, 'src'))) {
    if (isCountedSource(path)) {
      lines += countCodeLines(await readFile(join(packageDirectory, 'src', path), 'utf8'))
    }
  }

  return {
    name,
    directory,
    files: packed,
    gzipBytes: gzipSync(Buffer.concat(contents)).length,
    lines,
    target,
  }
}

/** Measures every package under `root/packages` that has a manifest. */
export async function measureWorkspace(
  at: Root,
  targets: Readonly<Record<string, number>>,
): Promise<PackageSize[]> {
  const root = layoutOf(at).typescript
  const sizes: PackageSize[] = []
  for (const directory of await listPackages(root)) {
    const manifest = await stat(join(root, 'packages', directory, 'package.json')).catch(() => null)
    if (!manifest?.isFile()) continue
    sizes.push(await measurePackage(root, directory, targets[directory] ?? null))
  }
  return sizes
}

/** Formats the report lines and the NFR-3 warnings. */
export function formatSizes(sizes: readonly PackageSize[]): {
  report: string[]
  warnings: string[]
} {
  const report: string[] = []
  const warnings: string[] = []
  for (const size of sizes) {
    const target = size.target === null ? 'no target' : `target ${size.target}`
    report.push(
      `${size.name}: ${size.files.length} files, ${size.gzipBytes} B gzip, ${size.lines} non-test lines (${target})`,
    )
    for (const file of size.files) report.push(`  ${file.path} ${file.bytes} B`)
    if (size.target !== null && size.lines > size.target) {
      warnings.push(
        `${size.name} has ${size.lines} non-test lines, above its target of ${size.target} (NFR-3)`,
      )
    }
  }
  return { report, warnings }
}
