// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG38 (ADR 0018, section 9): the non-test lines of the Python packages and Rust crates,
// beside the TypeScript report, which this module leaves unchanged (`SIZE_TARGETS`,
// `measureWorkspace`).
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listFiles } from './dist.ts'
import { lexPython, type PyStatement } from './python-lexer.ts'
import { lexRust } from './rust-lexer.ts'

export type LanguageSize = {
  language: 'python' | 'rust'
  name: string
  directory: string
  lines: number
  target: number | null
}

/**
 * ADR 0018, section 9 (the maintainer's D5, 2026-12-04): non-test line targets of the Python
 * packages, by directory under `python/`. The tripwires (core 3,150, testing 1,080,
 * provider-http 2,050, tools 600) stop the work for a decision (ADR 0009).
 */
export const SIZE_TARGETS_PY: Readonly<Record<string, number>> = {
  core: 3300,
  testing: 1150,
  'provider-http': 2200,
  tools: 650,
}

/**
 * ADR 0018, section 9 (the maintainer's D5, with the core row of the D1-yes branch, 2026-12-04):
 * non-test line targets of the Rust crates, by directory under `rust/`. The tripwires (core 3,450,
 * testing 1,430, provider-http 2,650, tools 780) stop the work for a decision (ADR 0009).
 */
export const SIZE_TARGETS_RS: Readonly<Record<string, number>> = {
  core: 3650,
  testing: 1500,
  'provider-http': 2800,
  tools: 850,
}

/**
 * Counts the lines holding Rust code (ADR 0018, section 9): blank lines and comment lines (`//`,
 * `///`, `//!`, block comments) are skipped; every line of a string literal counts.
 */
export const countRustCodeLines = (source: string): number => lexRust(source).codeLines.size

/** A `def`, `async def` or `class` header: the next statement may be a docstring. */
const opensDocumentedBlock = (statement: PyStatement): boolean => {
  const first = statement[0]?.value === 'async' ? statement[1] : statement[0]
  return (first?.value === 'def' || first?.value === 'class') && statement.at(-1)?.value === ':'
}

/**
 * Counts the lines holding Python code (ADR 0018, section 9): blank lines, comment lines and
 * docstrings (a string literal that is the first statement of a module, class or function) are
 * skipped. Every line of another string literal counts, blank ones included.
 */
export function countPythonCodeLines(source: string): number {
  const code = new Set<number>()
  let expectDocstring = true
  for (const statement of lexPython(source).statements) {
    const only = statement.length === 1 ? statement[0] : undefined
    const isDocstring = expectDocstring && only?.kind === 'string' && !/^[bBfF]/.test(only.value)
    if (!isDocstring) {
      for (const token of statement) {
        for (let line = token.line; line <= token.endLine; line++) code.add(line)
      }
    }
    expectDocstring = opensDocumentedBlock(statement)
  }
  return code.size
}

/** The `name` of a pyproject.toml's `[project]` table, read as text (no TOML parser). */
export function projectName(pyproject: string): string | null {
  let inProject = false
  for (const line of pyproject.split('\n')) {
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(line)
    if (section) inProject = section[1]?.trim() === 'project'
    const name = inProject ? /^\s*name\s*=\s*"([^"]+)"/.exec(line) : null
    if (name) return name[1] ?? null
  }
  return null
}

/** The package directories under `root/python`: those with a `pyproject.toml`, sorted. */
export async function pythonPackageDirectories(root: string): Promise<string[]> {
  const entries = await readdir(join(root, 'python'), { withFileTypes: true }).catch(() => [])
  const directories: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const manifest = await readFile(join(root, 'python', entry.name, 'pyproject.toml'), 'utf8')
      .then(() => true)
      .catch(() => false)
    if (manifest) directories.push(entry.name)
  }
  return directories.sort()
}

/** The crate directories under `root/rust`: those whose Cargo.toml has a `[package]` table, sorted. */
export async function rustCrateDirectories(root: string): Promise<string[]> {
  const entries = await readdir(join(root, 'rust'), { withFileTypes: true }).catch(() => [])
  const directories: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'target') continue
    const manifest = await readFile(join(root, 'rust', entry.name, 'Cargo.toml'), 'utf8').catch(
      () => '',
    )
    if (/^\s*\[package\]\s*(?:#.*)?$/m.test(manifest)) directories.push(entry.name)
  }
  return directories.sort()
}

/** Measures every package under `root/python` that has a `pyproject.toml`; `tests/` never counts. */
export async function measurePython(
  root: string,
  targets: Readonly<Record<string, number>>,
): Promise<LanguageSize[]> {
  const sizes: LanguageSize[] = []
  for (const directory of await pythonPackageDirectories(root)) {
    const packageDirectory = join(root, 'python', directory)
    const manifest = await readFile(join(packageDirectory, 'pyproject.toml'), 'utf8')
    let lines = 0
    for (const path of await listFiles(join(packageDirectory, 'src')).catch(() => [])) {
      if (path.endsWith('.py')) {
        lines += countPythonCodeLines(await readFile(join(packageDirectory, 'src', path), 'utf8'))
      }
    }
    sizes.push({
      language: 'python',
      name: projectName(manifest) ?? directory,
      directory,
      lines,
      target: targets[directory] ?? null,
    })
  }
  return sizes
}

/** The `name` of a Cargo.toml's `[package]` table, read as text (no TOML parser). */
function crateName(manifest: string): string | null {
  let inPackage = false
  for (const line of manifest.split('\n')) {
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(line)
    if (section) inPackage = section[1]?.trim() === 'package'
    const name = inPackage ? /^\s*name\s*=\s*"([^"]+)"/.exec(line) : null
    if (name) return name[1] ?? null
  }
  return null
}

/**
 * Measures every crate under `root/rust`: the `.rs` files of its `src/`, except those named
 * `tests.rs` (unit tests); `tests/` never counts.
 */
export async function measureRust(
  root: string,
  targets: Readonly<Record<string, number>>,
): Promise<LanguageSize[]> {
  const sizes: LanguageSize[] = []
  for (const directory of await rustCrateDirectories(root)) {
    const crateDirectory = join(root, 'rust', directory)
    const manifest = await readFile(join(crateDirectory, 'Cargo.toml'), 'utf8')
    let lines = 0
    for (const path of await listFiles(join(crateDirectory, 'src')).catch(() => [])) {
      if (path.endsWith('.rs') && path.split('/').at(-1) !== 'tests.rs') {
        lines += countRustCodeLines(await readFile(join(crateDirectory, 'src', path), 'utf8'))
      }
    }
    sizes.push({
      language: 'rust',
      name: crateName(manifest) ?? directory,
      directory,
      lines,
      target: targets[directory] ?? null,
    })
  }
  return sizes
}

/** Formats the report lines and the over-target warnings, as `formatSizes` does for TypeScript. */
export function formatLanguageSizes(sizes: readonly LanguageSize[]): {
  report: string[]
  warnings: string[]
} {
  const report: string[] = []
  const warnings: string[] = []
  for (const size of sizes) {
    const target = size.target === null ? 'no target' : `target ${size.target}`
    report.push(`${size.language} ${size.name}: ${size.lines} non-test lines (${target})`)
    if (size.target !== null && size.lines > size.target) {
      warnings.push(
        `${size.language} ${size.name} has ${size.lines} non-test lines, above its target of ${size.target} (NFR-3)`,
      )
    }
  }
  return { report, warnings }
}
