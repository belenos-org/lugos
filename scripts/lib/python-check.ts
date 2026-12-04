// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// py-check (ADR 0018, sections 6 and 8; FR-LANG14): the Python tree passes `ruff format --check`,
// `ruff check`, pyright in strict mode and `pyright --verifytypes` per package, with no
// diagnostic, and holds none of the banned constructs. ruff comes from python/.venv and pyright
// from the root node_modules; `--verifytypes` reads no configuration file and asks the `python`
// found on PATH for its search paths, so it runs with python/.venv/bin first on PATH.
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { delimiter, join, relative } from 'node:path'
import { pythonFiles } from './deps-python.ts'
import { importsOf, lexPython, type PyStatement } from './python-lexer.ts'
import { pythonPackageDirectories } from './size-languages.ts'

export type CheckViolation = { path: string; reason: string }

/** The repository these scripts belong to: the tools come from it, whatever tree is checked. */
const REPOSITORY = join(import.meta.dirname, '..', '..')
export const PYRIGHT = join(REPOSITORY, 'node_modules', 'pyright', 'index.js')
export const RUFF = join(REPOSITORY, 'python', '.venv', 'bin', 'ruff')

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

/** pyright in strict mode over `root/python` (python/pyrightconfig.json): any diagnostic fails. */
export function pyrightViolations(root: string): CheckViolation[] {
  const config = join(root, 'python', 'pyrightconfig.json')
  const result = run(process.execPath, [PYRIGHT, '--project', config, '--outputjson'], root)
  const report = parsePyright(result.stdout)
  if (report === null) return [broken('pyright', result)]
  return diagnosticsOf(report.generalDiagnostics).map((item) => fromDiagnostic(root, item))
}

/** The import name of a package directory: `provider-http` is `lugos.provider_http`. */
export const importName = (directory: string): string => `lugos.${directory.replace(/-/g, '_')}`

/**
 * `pyright --verifytypes` for one package, which also checks that pyright resolves it from
 * python/.venv: every public symbol's type is known; every general diagnostic, and every
 * diagnostic of a `lugos.*` symbol, fails.
 */
export function verifyTypesViolations(root: string, module: string): CheckViolation[] {
  const bin = join(root, 'python', '.venv', 'bin')
  const env = { ...process.env, PATH: [bin, process.env.PATH ?? ''].join(delimiter) }
  const result = run(
    process.execPath,
    [PYRIGHT, '--verifytypes', module, '--outputjson'],
    root,
    env,
  )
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

/** Every py-check rule over the tree at `root`. */
export async function checkPython(root: string): Promise<CheckViolation[]> {
  const violations = [
    ...ruffViolations(root),
    ...(await scanBannedConstructs(root)),
    ...pyrightViolations(root),
  ]
  for (const directory of await pythonPackageDirectories(root)) {
    violations.push(...verifyTypesViolations(root, importName(directory)))
  }
  return violations
}
