// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// rs-test and rs-test-latest (ADR 0018, sections 7 and 8): the workspace's tests with
// `cargo test --offline --locked`, on the MSRV toolchain with coverage and on the current stable
// one without. Coverage uses `-C instrument-coverage` and the `llvm-tools` component of the image:
// `llvm-profdata merge` then `llvm-cov export --summary-only`, read here. Lines are measured;
// branch coverage needs an unstable flag on 1.85, so regions stand in for branches (NFR-LANG4).
import { type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { listFiles } from './dist.ts'
import { lexRust } from './rust-lexer.ts'
import { rustCrateDirectories } from './size-languages.ts'

export const RS_COVERAGE_THRESHOLDS = { lines: 90, regions: 85 } as const
/** The crates whose reference package `vitest.config.ts` covers: core and tools in wave 1, then hitl, rag, evals and otel in wave 2, then the wave-3 crates as they come (ADR 0021). */
export const RS_COVERED: readonly string[] = [
  'core',
  'tools',
  'hitl',
  'rag',
  'evals',
  'otel',
  'context',
  'models',
  'governance',
  'mcp',
  'a2a',
  'ag-ui',
  'axum',
]

export type RustCoverage = { lines: number; regions: number }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const counts = (value: unknown): { count: number; covered: number } | null =>
  isRecord(value) && typeof value.count === 'number' && typeof value.covered === 'number'
    ? { count: value.count, covered: value.covered }
    : null

const percent = (covered: number, total: number): number =>
  total === 0 ? 100 : Math.round((covered / total) * 1000) / 10

/**
 * The line and region coverage of the crate `rust/<directory>`: the files of its `src/` in an
 * `llvm-cov export` report, without the unit-test files `tests.rs`; null when it has none.
 * `root` is the repository's absolute path as the report names it.
 */
export function crateCoverage(
  report: unknown,
  root: string,
  directory: string,
): RustCoverage | null {
  const data = isRecord(report) && Array.isArray(report.data) ? report.data : []
  const prefix = `${root.replace(/\/$/, '')}/rust/${directory}/src/`
  let files = 0
  const lines = { count: 0, covered: 0 }
  const regions = { count: 0, covered: 0 }
  for (const part of data) {
    const entries = isRecord(part) && Array.isArray(part.files) ? part.files : []
    for (const file of entries) {
      if (!isRecord(file) || typeof file.filename !== 'string') continue
      if (!file.filename.startsWith(prefix) || file.filename.endsWith('/tests.rs')) continue
      const summary = isRecord(file.summary) ? file.summary : {}
      const fileLines = counts(summary.lines)
      const fileRegions = counts(summary.regions)
      if (fileLines === null || fileRegions === null) continue
      files++
      lines.count += fileLines.count
      lines.covered += fileLines.covered
      regions.count += fileRegions.count
      regions.covered += fileRegions.covered
    }
  }
  if (files === 0) return null
  return {
    lines: percent(lines.covered, lines.count),
    regions: percent(regions.covered, regions.count),
  }
}

/**
 * Each threshold the crate misses, naming it. A crate whose `src/` has no coverable line
 * (`codeLines`, from `coverableLines`) has nothing to cover: llvm-cov lists no file for it, as
 * Python's coverage counts an empty package as covered (maintainer, 4 Dec).
 */
export function rustCoverageViolations(
  directory: string,
  coverage: RustCoverage | null,
  codeLines = Number.POSITIVE_INFINITY,
): string[] {
  const name = `rust/${directory}`
  if (coverage === null && codeLines === 0) return []
  if (coverage === null) {
    return [`${name}: no coverage data: the crate has no tests, or they did not run`]
  }
  const violations: string[] = []
  if (coverage.lines < RS_COVERAGE_THRESHOLDS.lines) {
    violations.push(
      `${name}: line coverage ${coverage.lines} % is below ${RS_COVERAGE_THRESHOLDS.lines} %`,
    )
  }
  if (coverage.regions < RS_COVERAGE_THRESHOLDS.regions) {
    violations.push(
      `${name}: region coverage ${coverage.regions} % is below ${RS_COVERAGE_THRESHOLDS.regions} %`,
    )
  }
  return violations
}

/**
 * The code lines of a source that coverage could map: the lines `bun run size` counts, without
 * the crate attributes (`#![forbid(unsafe_code)]`, …), which compile to no function.
 */
export function coverableLines(source: string): number {
  const { code, codeLines } = lexRust(source)
  const lines = code.split('\n')
  return [...codeLines].filter((line) => !/^\s*#!\[/.test(lines[line - 1] ?? '')).length
}

/** The coverable lines of the crate `root/rust/<directory>`: its `src/`, without `tests.rs`. */
async function crateCoverableLines(root: string, directory: string): Promise<number> {
  const source = join(root, 'rust', directory, 'src')
  let lines = 0
  for (const path of await listFiles(source).catch(() => [])) {
    if (path.endsWith('.rs') && path.split('/').at(-1) !== 'tests.rs') {
      lines += coverableLines(await readFile(join(source, path), 'utf8'))
    }
  }
  return lines
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

type Run = (
  command: string,
  args: string[],
  env?: Record<string, string>,
) => SpawnSyncReturns<string>

/** The `llvm-tools` folder of the toolchain the workspace uses. */
function llvmTools(run: Run): string | null {
  const sysroot = run('rustc', ['--print', 'sysroot']).stdout?.trim()
  const host = /^host:\s*(\S+)/m.exec(run('rustc', ['-vV']).stdout ?? '')?.[1]
  return sysroot && host ? join(sysroot, 'lib', 'rustlib', host, 'bin') : null
}

/**
 * Runs the workspace's tests under `root/rust` and returns the failures; with `coverage`, also
 * the coverage of the covered crates against the thresholds. No workspace yet: nothing runs.
 */
export async function runRustTests(
  root: string,
  options: { coverage: boolean },
): Promise<{ crates: string[]; failures: string[]; skipped: boolean }> {
  root = resolve(root)
  const workspace = join(root, 'rust')
  if (!(await exists(join(workspace, 'Cargo.toml')))) {
    return { crates: [], failures: [], skipped: true }
  }
  const crates = await rustCrateDirectories(root)
  const run: Run = (command, args, env = {}) =>
    spawnSync(command, args, {
      cwd: workspace,
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 256 * 1024 * 1024,
    })
  // Every feature, so that the `ureq` transport's tests run (ADR 0022, section 5).
  const offline = ['--workspace', '--offline', '--locked', '--all-features']

  if (!options.coverage) {
    const result = spawnSync('cargo', ['test', ...offline], { cwd: workspace, stdio: 'inherit' })
    return {
      crates,
      failures: result.status === 0 ? [] : [`rust: the tests failed (exit ${result.status})`],
      skipped: false,
    }
  }

  const profiles = join(root, '.cache', 'rust', 'profraw')
  await rm(profiles, { recursive: true, force: true })
  await mkdir(profiles, { recursive: true })
  const env = {
    RUSTFLAGS: '-C instrument-coverage',
    LLVM_PROFILE_FILE: join(profiles, '%p-%m.profraw'),
    CARGO_TARGET_DIR: join(workspace, 'target', 'coverage'),
  }
  // Doctests are not instrumented on 1.85 without an unstable flag: rs-check runs them.
  const build = run(
    'cargo',
    ['test', ...offline, '--tests', '--no-run', '--message-format=json'],
    env,
  )
  if (build.status !== 0) {
    return {
      crates,
      failures: [`rust: the tests did not build (exit ${build.status})`],
      skipped: false,
    }
  }
  const objects = (build.stdout ?? '').split('\n').flatMap((line) => {
    const message: unknown = line.startsWith('{') ? JSON.parse(line) : null
    return isRecord(message) && typeof message.executable === 'string' ? [message.executable] : []
  })
  const result = spawnSync('cargo', ['test', ...offline, '--tests'], {
    cwd: workspace,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    return { crates, failures: [`rust: the tests failed (exit ${result.status})`], skipped: false }
  }
  const covered = crates.filter((directory) => RS_COVERED.includes(directory))
  if (covered.length === 0) return { crates, failures: [], skipped: false }

  const tools = llvmTools(run)
  const raw = (await readdir(profiles)).filter((name) => name.endsWith('.profraw'))
  const merged = join(profiles, 'merged.profdata')
  const failures: string[] = []
  let report: unknown = null
  if (tools !== null && raw.length > 0) {
    const merge = run(join(tools, 'llvm-profdata'), [
      'merge',
      '-sparse',
      ...raw.map((name) => join(profiles, name)),
      '-o',
      merged,
    ])
    const exported =
      merge.status === 0
        ? run(join(tools, 'llvm-cov'), [
            'export',
            '--summary-only',
            `--instr-profile=${merged}`,
            ...objects.flatMap((object) => ['--object', object]),
          ])
        : null
    if (exported?.status === 0) {
      report = JSON.parse(exported.stdout)
      await writeFile(join(root, '.cache', 'rust', 'coverage.json'), exported.stdout)
    }
  }
  for (const directory of covered) {
    const lines = await crateCoverableLines(root, directory)
    failures.push(
      ...rustCoverageViolations(directory, crateCoverage(report, root, directory), lines),
    )
  }
  return { crates, failures, skipped: false }
}
