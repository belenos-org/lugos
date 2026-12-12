// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// py-check (ADR 0018, sections 6 and 8; FR-LANG14): the Python tree passes `ruff format --check`,
// `ruff check`, pyright in strict mode and `pyright --verifytypes` per package, with no
// diagnostic, and holds none of the banned constructs. ruff comes from python/.venv and pyright
// from the root node_modules; `--verifytypes` reads no configuration file and asks the `python`
// found on PATH for its search paths, so it runs with python/.venv/bin first on PATH.
// `checkPython` runs pyright with `--threads` and one `--verifytypes` process per package at once,
// in a bounded pool (lugos-270); the violations keep the order of the sequential run.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { parsePythonGraph, pythonFiles } from './deps-python.ts'
import { pooled } from './pool.ts'
import { importsOf, lexPython, type PyStatement } from './python-lexer.ts'
import { pythonPackageDirectories } from './size-languages.ts'

export type CheckViolation = { path: string; reason: string }

/** The repository these scripts belong to: the tools come from it, whatever tree is checked. */
const REPOSITORY = join(import.meta.dirname, '..', '..')
export const PYRIGHT = join(REPOSITORY, 'node_modules', 'pyright', 'index.js')
export const RUFF = join(REPOSITORY, 'python', '.venv', 'bin', 'ruff')
/** pyright's checker threads, and the pyright processes `checkPython` runs at once. */
export const PYRIGHT_THREADS = Math.max(1, Math.min(8, availableParallelism()))
export const PYRIGHT_PROCESSES = Math.max(1, Math.floor(availableParallelism() / 3))

const TYPING_MODULES = new Set(['typing', 'typing_extensions'])
const BANNED_NAMES: Readonly<Record<string, string>> = {
  Any: 'typing.Any is banned: name the type (ADR 0018, section 6)',
  cast: 'typing.cast is banned: make the value its type honestly (ADR 0018, section 6)',
}

/** The names a statement binds to the typing modules (`import typing as t` binds `t`). */
const typingAliases = (statement: PyStatement): string[] =>
  statement[0]?.value === 'import'
    ? importsOf(statement).flatMap(({ module, names }) =>
        TYPING_MODULES.has(module) ? names.map(({ alias }) => alias) : [],
      )
    : []

/** FR-LANG14: `typing.Any`, `typing.cast`, `# type: ignore`, and any `# pyright:` comment but `strict`. */
export function findBannedConstructs(path: string, content: string): CheckViolation[] {
  const found: { line: number; reason: string }[] = []
  const { tokens, statements } = lexPython(content)
  for (const token of tokens) {
    if (token.kind !== 'comment') continue
    if (/#\s*type:\s*ignore\b/.test(token.value)) {
      found.push({
        line: token.line,
        reason: '"# type: ignore" is banned: fix the type error (ADR 0018, section 6)',
      })
    }
    const pyright = /#\s*pyright:\s*(\w+)/.exec(token.value)?.[1]
    if (pyright !== undefined && pyright !== 'strict') {
      found.push({
        line: token.line,
        reason: `"# pyright: ${pyright}" is banned: fix the type error (ADR 0018, section 6)`,
      })
    }
  }
  const aliases = new Set(statements.flatMap(typingAliases))
  for (const statement of statements) {
    for (const { module, names } of importsOf(statement)) {
      if (statement[0]?.value !== 'from' || !TYPING_MODULES.has(module)) continue
      for (const { name } of names) {
        const reason = BANNED_NAMES[name]
        const token = statement.find((candidate) => candidate.value === name)
        if (reason !== undefined && token) found.push({ line: token.line, reason })
      }
    }
    statement.forEach((token, index) => {
      const member = statement[index + 2]
      const reason = member ? BANNED_NAMES[member.value] : undefined
      if (
        token.kind === 'name' &&
        aliases.has(token.value) &&
        statement[index - 1]?.value !== '.' &&
        statement[index + 1]?.value === '.' &&
        member?.kind === 'name' &&
        reason !== undefined
      ) {
        found.push({ line: member.line, reason })
      }
    })
  }
  return found
    .sort((a, b) => a.line - b.line)
    .map(({ line, reason }) => ({ path, reason: `line ${line}: ${reason}` }))
}

/** The banned constructs over every Python file of `root/python`, sorted by path. */
export async function scanBannedConstructs(root: string): Promise<CheckViolation[]> {
  const violations: CheckViolation[] = []
  const paths = (await pythonFiles(join(root, 'python'))).map((file) => relative(root, file))
  for (const path of paths.sort()) {
    violations.push(...findBannedConstructs(path, await readFile(join(root, path), 'utf8')))
  }
  return violations
}

type Run = { status: number | null; stdout: string; stderr: string }

function run(command: string, args: readonly string[], cwd: string, env = process.env): Run {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' })
  if (result.error) {
    return { status: null, stdout: '', stderr: `${command}: ${result.error.message}` }
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** `run` without blocking, so that several tools run at once. */
export function runAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env = process.env,
): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) =>
      resolve({ status: null, stdout: '', stderr: `${command}: ${error.message}` }),
    )
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

/** A tool that failed without a result to read: the gate fails, naming the tool. */
const broken = (tool: string, result: Run): CheckViolation => ({
  path: 'python',
  reason: `${tool} did not run (exit ${result.status}): ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
})

/** `ruff format --check` and `ruff check` with the settings of `root/python/pyproject.toml`. */
export function ruffViolations(root: string): CheckViolation[] {
  const cwd = join(root, 'python')
  const violations: CheckViolation[] = []
  const format = run(RUFF, ['format', '--check', '--no-cache', '.'], cwd)
  for (const line of format.stdout.split('\n')) {
    const file = /^Would reformat: (.+)$/.exec(line.trim())?.[1]
    if (file) violations.push({ path: `python/${file}`, reason: 'is not formatted: ruff format' })
  }
  if (format.status !== 0 && violations.length === 0) violations.push(broken('ruff format', format))

  const lint = run(RUFF, ['check', '--no-cache', '--output-format', 'concise', '.'], cwd)
  const before = violations.length
  for (const line of lint.stdout.split('\n')) {
    const match = /^(.+?\.py):(\d+):\d+: (.+)$/.exec(line.trim())
    if (match) {
      violations.push({
        path: `python/${match[1]}`,
        reason: `line ${match[2]}: ${match[3]} (ruff)`,
      })
    }
  }
  if (lint.status !== 0 && violations.length === before) violations.push(broken('ruff check', lint))
  return violations
}

type PyrightDiagnostic = {
  file?: string
  severity?: string
  message?: string
  rule?: string
  range?: { start?: { line?: number } }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Reads pyright's `--outputjson` without trusting its shape. */
function parsePyright(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

const diagnosticsOf = (value: unknown): PyrightDiagnostic[] =>
  Array.isArray(value) ? value.filter(isRecord) : []

function fromDiagnostic(root: string, diagnostic: PyrightDiagnostic): CheckViolation {
  const path = diagnostic.file ? relative(root, diagnostic.file) : 'python'
  const line = diagnostic.range?.start?.line
  const where = line === undefined ? '' : `line ${line + 1}: `
  const rule = diagnostic.rule ? ` (${diagnostic.rule})` : ''
  return { path, reason: `${where}${diagnostic.severity}: ${diagnostic.message}${rule}` }
}

const pyrightArgs = (root: string) => [
  PYRIGHT,
  '--project',
  join(root, 'python', 'pyrightconfig.json'),
  '--threads',
  String(PYRIGHT_THREADS),
  '--outputjson',
]

/** pyright in strict mode over `root/python` (python/pyrightconfig.json): any diagnostic fails. */
export function pyrightViolations(root: string): CheckViolation[] {
  return pyrightReport(root, run(process.execPath, pyrightArgs(root), root))
}

function pyrightReport(root: string, result: Run): CheckViolation[] {
  const report = parsePyright(result.stdout)
  if (report === null) return [broken('pyright', result)]
  return diagnosticsOf(report.generalDiagnostics).map((item) => fromDiagnostic(root, item))
}

/** The import name of a package directory: `provider-http` is `lugos.provider_http`. */
export const importName = (directory: string): string => `lugos.${directory.replace(/-/g, '_')}`

/**
 * `pyright --verifytypes` for one package, which also checks that pyright resolves it from
 * python/.venv: every public symbol's type is known; every general diagnostic, and every
 * diagnostic of a `lugos.*` symbol, fails. What a package may depend on outside lugos has types of
 * its own, complete or not: see `verifyTypesArgs`.
 */
export function verifyTypesViolations(root: string, module: string): CheckViolation[] {
  return verifyTypesReport(
    root,
    module,
    run(process.execPath, verifyTypesArgs(root, module), root, venvEnv(root)),
  )
}

/**
 * A distribution whose graph entry lists a third-party package under `python` is judged on its own
 * symbols only: FastAPI's types are incomplete, and `lugos_router` returns one (maintainer, 12 Dec,
 * "M23 Q6 approved"; ADR 0029, section 11). Every other distribution is judged whole.
 */
function verifyTypesArgs(root: string, module: string): string[] {
  const path = join(root, 'dependency-graph.json')
  const graph = existsSync(path) ? parsePythonGraph(JSON.parse(readFileSync(path, 'utf8'))) : {}
  const name = `@lugos/${module.replace(/^lugos\./, '').replace(/_/g, '-')}`
  const external = (graph[name]?.python ?? []).length > 0 ? ['--ignoreexternal'] : []
  return [PYRIGHT, '--verifytypes', module, ...external, '--outputjson']
}

const venvEnv = (root: string) => ({
  ...process.env,
  PATH: [join(root, 'python', '.venv', 'bin'), process.env.PATH ?? ''].join(delimiter),
})

function verifyTypesReport(root: string, module: string, result: Run): CheckViolation[] {
  const report = parsePyright(result.stdout)
  const completeness = report?.typeCompleteness
  if (report === null || !isRecord(completeness)) return [broken('pyright --verifytypes', result)]
  if (completeness.moduleRootDirectory === '') {
    return [
      {
        path: 'python/.venv',
        reason: `pyright cannot resolve ${module}: is it installed in python/.venv? Run scripts/ci-local.sh install`,
      },
    ]
  }
  // Only lugos's own symbols are judged (maintainer, 4 Dec): a public class deriving from the
  // standard library's (the offline test cases of lugos.testing) lists the inherited members as
  // symbols of their own, which the typeshed stubs leave without docstrings. A diagnostic about a
  // lugos symbol, such as an unknown external base class, stays, as do the general diagnostics.
  const symbols = (
    Array.isArray(completeness.symbols) ? completeness.symbols.filter(isRecord) : []
  ).filter((symbol) => typeof symbol.name === 'string' && symbol.name.startsWith('lugos.'))
  return [
    ...diagnosticsOf(report.generalDiagnostics),
    ...symbols.flatMap((symbol) => diagnosticsOf(symbol.diagnostics)),
  ]
    .filter(({ severity }) => severity === 'error' || severity === 'warning')
    .map((item) => {
      const { path, reason } = fromDiagnostic(root, item)
      return { path, reason: `${reason} [${module}]` }
    })
}

/**
 * Every py-check rule over the tree at `root`: ruff, the banned constructs, pyright strict, then
 * `--verifytypes` per package, in that order; the pyright processes run at once.
 */
export async function checkPython(root: string): Promise<CheckViolation[]> {
  const modules = (await pythonPackageDirectories(root)).map(importName)
  const ruff = ruffViolations(root)
  const [banned, strict, verified] = await Promise.all([
    scanBannedConstructs(root),
    runAsync(process.execPath, pyrightArgs(root), root).then((result) =>
      pyrightReport(root, result),
    ),
    pooled(
      modules.map(
        (module) => () =>
          runAsync(process.execPath, verifyTypesArgs(root, module), root, venvEnv(root)).then(
            (result) => verifyTypesReport(root, module, result),
          ),
      ),
      PYRIGHT_PROCESSES,
    ),
  ])
  return [...ruff, ...banned, ...strict, ...verified.flat()]
}
