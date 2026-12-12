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
 * ADR 0018, section 9 (the maintainer's D5, 2026-12-04; wave 2 and the core row, 2026-12-05):
 * non-test line targets of the Python packages, by directory under `python/`. The tripwires
 * (core 3,550 (raised from 3,250 with its target from 3,400 to 3,600 by the maintainer, 2026-12-10, ADR 0026 §11, for the media port), testing 3,100 (raised from 2,900 by the maintainer, 2026-12-09, for the listable vector contract, `lugos-jn3`, then from 2,950 with its target from 3,050 to 3,100 by the maintainer, 2026-12-11, ADR 0028 §4, for the run-handle contract, `lugos-9tm.16`), provider-http 2,050, tools 600, hitl 1,780, rag 580, evals 1,950 (raised from 1,750 by the maintainer, 2026-12-06),
 * otel 880) stop the work for a decision (ADR 0009). Wave 3 (ADR 0021 §9, the maintainer's Q3,
 * 2026-12-07): context 320, models 500, governance 1,750, with the tripwires context 260, models
 * 430, governance 1,550 (`SIZE_TRIPWIRES_PY`). Wave 4 (ADR 0024 §6, the maintainer's Q2,
 * 2026-12-10): a2ui 700, ag-ui 1,900 (with the router), mcp 1,200, a2a 850, with the tripwires
 * a2ui 600, ag-ui 1,700, mcp 1,050, a2a 750 (`SIZE_TRIPWIRES_PY`). Wave 5 (ADR 0029 §8, the
 * maintainer's Q3, 2026-12-12): fastapi 250, with the tripwire 200 (`SIZE_TRIPWIRES_PY`). A target
 * whose package does not exist yet is not read.
 */
export const SIZE_TARGETS_PY: Readonly<Record<string, number>> = {
  core: 3600,
  testing: 3100,
  'provider-http': 2200,
  tools: 650,
  hitl: 1900,
  rag: 650,
  evals: 2000,
  otel: 950,
  context: 320,
  models: 500,
  governance: 1750,
  a2ui: 700,
  'ag-ui': 1900,
  mcp: 1200,
  a2a: 850,
  fastapi: 250,
}

/**
 * ADR 0018, section 9 (the maintainer's D5, with the core row of the D1-yes branch, 2026-12-04;
 * wave 2, 2026-12-05): non-test line targets of the Rust crates, by directory under `rust/`. The
 * tripwires (core 4,230 (raised from 3,750 by the maintainer, 2026-12-07, ADR 0020 §9, then from 3,800 with its target from 3,950 to 4,200 by the maintainer, 2026-12-10, ADR 0026 §11, for the media port, then from 4,150 with its target from 4,200 to 4,230 by the maintainer, 2026-12-11, ADR 0027 §8, for the moved HTTP transport, then from 4,180 by the maintainer, 2026-12-12, ADR 0027 §8, for `lugos-hkn` and `lugos-8d1`), testing 3,660 (raised from 3,450 by the maintainer, 2026-12-07, ADR 0020 §9, then from 3,500 with its target from 3,650 to 3,800, ADR 0021 §9, then from 3,650 by the maintainer, 2026-12-08, for the wave-3 adversarial contract case, `lugos-wzd.3`, then to 3,720 by the maintainer, 2026-12-09, for the listable vector contract, `lugos-jn3`), provider-http 2,650, tools 820 (raised from 780 by the maintainer, 2026-12-06), hitl 2,150, rag 950 (raised from 800 by the maintainer, 2026-12-06),
 * evals 2,350 (raised from 2,250 by the maintainer, 2026-12-05), otel 1,160) stop the work for a
 * decision (ADR 0009). Wave 3 (ADR 0021 §9, the maintainer's Q3, 2026-12-07): context 500 (raised
 * from 480 by the maintainer, 2026-12-10, ADR 0026 §11), models 720, governance 2,300, with the
 * tripwires context 460 (raised from 420 by the maintainer, 2026-12-10, ADR 0026 §11), models 670 (raised from 640 by the
 * maintainer, 2026-12-07, after the M18 judgment's N-1 and N-2), governance 2,050
 * (`SIZE_TRIPWIRES_RS`). Wave 4 (ADR 0027 §8, the maintainer's Q4, 2026-12-11): mcp 1,600, a2a
 * 1,250, with the tripwires mcp 1,450, a2a 1,100 (`SIZE_TRIPWIRES_RS`). Wave 5 (ADR 0029 §8, the
 * maintainer's Q3, 2026-12-12): ag-ui 2,100, axum 350, with the tripwires ag-ui 1,900, axum 280
 * (`SIZE_TRIPWIRES_RS`). A target whose crate does not exist yet is not read.
 */
export const SIZE_TARGETS_RS: Readonly<Record<string, number>> = {
  core: 4230,
  testing: 3800,
  'provider-http': 2800,
  tools: 850,
  hitl: 2300,
  rag: 1000,
  evals: 2450,
  otel: 1250,
  context: 500,
  models: 720,
  governance: 2300,
  mcp: 1600,
  a2a: 1250,
  'ag-ui': 2100,
  axum: 350,
}

/**
 * ADR 0021 §9 (FR-PRT3) and ADR 0024 §6 (FR-PRO2): the tripwires of the wave-3 and wave-4 Python
 * packages, which fail the size report (`bun run size`), since passing one stops the task (ADR
 * 0009). Waves 1 and 2 keep their tripwires in the doc comment of `SIZE_TARGETS_PY`, where only
 * the targets warn.
 */
export const SIZE_TRIPWIRES_PY: Readonly<Record<string, number>> = {
  context: 260,
  models: 430,
  governance: 1550,
  a2ui: 600,
  'ag-ui': 1700,
  mcp: 1050,
  a2a: 750,
  fastapi: 200,
}
/**
 * ADR 0021 §9 (FR-PRT3) and ADR 0027 §8 (FR-RPP2): the tripwires of the wave-3 and wave-4 Rust
 * crates, as `SIZE_TRIPWIRES_PY`; context's raised from 420 by the maintainer, 2026-12-10 (ADR 0026
 * §11).
 */
export const SIZE_TRIPWIRES_RS: Readonly<Record<string, number>> = {
  context: 460,
  models: 670,
  governance: 2050,
  mcp: 1450,
  a2a: 1100,
  'ag-ui': 1900,
  axum: 280,
}

/**
 * FR-PRT3: the packages that fail the size report, each named with its number: one with no size
 * target, and one above its tripwire in `tripwires`.
 */
export function languageSizeFailures(
  sizes: readonly LanguageSize[],
  tripwires: Readonly<Record<string, number>>,
): string[] {
  const failures: string[] = []
  for (const size of sizes) {
    const tripwire = tripwires[size.directory]
    const name = `${size.language} ${size.name} has ${size.lines} non-test lines`
    if (size.target === null) failures.push(`${name} and no size target (ADR 0021 §9)`)
    else if (tripwire !== undefined && size.lines > tripwire) {
      failures.push(`${name}, above its tripwire of ${tripwire} (ADR 0021 §9)`)
    }
  }
  return failures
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
