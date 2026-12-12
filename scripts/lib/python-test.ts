// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// py-test and py-test-latest (ADR 0018, sections 6 and 8): each Python package's `unittest` suite,
// discovered under its `tests/`, with the interpreter of one environment (python/.venv on 3.11,
// python/.venv-3.14 on the latest line). With coverage, each package the reference covers must
// reach the reference's thresholds, read from coverage.py's JSON report (NFR-LANG4). Then the
// blocks of the Python READMEs tagged `python runnable` run (FR-LANG41).
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runPythonBlocks } from './readme-python.ts'
import { pythonPackageDirectories } from './size-languages.ts'

export const PY_COVERAGE_THRESHOLDS = { lines: 90, branches: 85 } as const
/**
 * The packages `vitest.config.ts` covers: core and tools in wave 1, then hitl, rag, evals and otel
 * in wave 2, then each wave-3 package once its directory exists (ADR 0021 §2), then each wave-4
 * package in the change that creates it, in `WAVE_4`'s order (ADR 0024 §5).
 */
export const PY_COVERED: readonly string[] = [
  'core',
  'tools',
  'hitl',
  'rag',
  'evals',
  'otel',
  'context',
  'models',
  'governance',
  'a2ui',
  'ag-ui',
  'mcp',
  'a2a',
  'fastapi',
]

export type CoverageTotals = { lines: number; branches: number }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const percent = (covered: number, total: number): number =>
  total === 0 ? 100 : Math.round((covered / total) * 1000) / 10

/** Line and branch percentages from the `totals` of `coverage json`, or null if unreadable. */
export function coverageTotals(report: unknown): CoverageTotals | null {
  const totals = isRecord(report) ? report.totals : undefined
  if (!isRecord(totals)) return null
  const { covered_lines, num_statements, covered_branches, num_branches } = totals
  if (
    typeof covered_lines !== 'number' ||
    typeof num_statements !== 'number' ||
    typeof covered_branches !== 'number' ||
    typeof num_branches !== 'number'
  ) {
    return null
  }
  return {
    lines: percent(covered_lines, num_statements),
    branches: percent(covered_branches, num_branches),
  }
}

/** Each threshold the package misses, naming it. */
export function coverageViolations(directory: string, totals: CoverageTotals | null): string[] {
  const name = `python/${directory}`
  if (totals === null) {
    return [`${name}: no coverage report: the package has no tests, or they did not run`]
  }
  const violations: string[] = []
  if (totals.lines < PY_COVERAGE_THRESHOLDS.lines) {
    violations.push(
      `${name}: line coverage ${totals.lines} % is below ${PY_COVERAGE_THRESHOLDS.lines} %`,
    )
  }
  if (totals.branches < PY_COVERAGE_THRESHOLDS.branches) {
    violations.push(
      `${name}: branch coverage ${totals.branches} % is below ${PY_COVERAGE_THRESHOLDS.branches} %`,
    )
  }
  return violations
}

/** `environment` is the folder under `python/`; with `coverage`, the covered packages are measured. */
export type PythonTestOptions = { environment: string; coverage: boolean }

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

/**
 * Runs each package's suite (`python -m unittest discover -s tests -t .` from the package
 * folder), with the run's output on this process's output, and returns the failures.
 */
export async function runPythonTests(
  root: string,
  options: PythonTestOptions,
): Promise<{ packages: string[]; failures: string[] }> {
  const python = join(root, 'python', options.environment, 'bin', 'python')
  const data = join(root, '.cache', 'coverage')
  const packages = await pythonPackageDirectories(root)
  const failures: string[] = []
  if (!(await exists(python))) {
    return { packages, failures: [`${python} is missing: run scripts/ci-local.sh install`] }
  }
  for (const directory of packages) {
    const cwd = join(root, 'python', directory)
    const measured = options.coverage && PY_COVERED.includes(directory)
    const hasTests = await exists(join(cwd, 'tests'))
    if (!hasTests) {
      if (measured) failures.push(...coverageViolations(directory, null))
      continue
    }
    const dataFile = join(data, `python-${directory}`)
    const discover = ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.']
    const args = measured
      ? [
          '-m',
          'coverage',
          'run',
          '--branch',
          `--data-file=${dataFile}`,
          `--source=${join(cwd, 'src')}`,
          ...discover,
        ]
      : discover
    if (measured) {
      await mkdir(data, { recursive: true })
      await rm(dataFile, { force: true })
    }
    console.log(`py-test: python/${directory} (${options.environment})`)
    const result = spawnSync(python, args, { cwd, stdio: 'inherit' })
    if (result.status !== 0) {
      failures.push(`python/${directory}: the tests failed (exit ${result.status})`)
      continue
    }
    if (!measured) continue
    const json = `${dataFile}.json`
    const report = spawnSync(
      python,
      ['-m', 'coverage', 'json', `--data-file=${dataFile}`, '-o', json, '-q'],
      { cwd, stdio: 'inherit' },
    )
    const text = report.status === 0 ? await readFile(json, 'utf8').catch(() => null) : null
    failures.push(
      ...coverageViolations(directory, coverageTotals(text === null ? null : JSON.parse(text))),
    )
  }
  // FR-LANG41: the README blocks tagged `python runnable`, with the same interpreter.
  failures.push(...runPythonBlocks(root, python))
  return { packages, failures }
}
