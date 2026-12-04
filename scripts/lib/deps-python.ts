// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Python rules of check-deps (ADR 0018, sections 6 and 8), read from the source text:
// - FR-LANG37: only the standard-library transport imports a network module, in sources and
//   tests alike (the suite runs with no network; a test reaches a server only through it);
// - FR-LANG15: a test class derives from lugos.testing's OfflineTestCase or OfflineAsyncTestCase,
//   whose tearDown checks the suite-wide network denial, never from unittest's directly.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { dottedName, importsOf, lexPython, stringContent } from './python-lexer.ts'

export type PythonViolation = { path: string; reason: string }

/** The only Python files allowed to import a network module (ADR 0018, section 6). */
export const AMBIENT_NETWORK_FILES: readonly string[] = [
  'python/provider-http/src/lugos/provider_http/_transport/stdlib.py',
]

/** Standard-library modules that open connections or listen on sockets. */
const NETWORK_MODULES = new Set([
  'socket',
  'ssl',
  'socketserver',
  'http.client',
  'http.server',
  'urllib.request',
  'ftplib',
  'smtplib',
  'poplib',
  'imaplib',
  'xmlrpc.client',
  'xmlrpc.server',
])
const DYNAMIC_IMPORTS = new Set(['__import__', 'import_module'])

/** The network modules a statement imports: `import a.b`, `from a import b`, `from a.b import c`. */
function networkModules(statement: Parameters<typeof importsOf>[0]): string[] {
  const found: string[] = []
  for (const { module, names } of importsOf(statement)) {
    if (module.startsWith('.')) continue
    if (NETWORK_MODULES.has(module)) found.push(module)
    else if (statement[0]?.value === 'from') {
      for (const { name } of names) {
        if (NETWORK_MODULES.has(`${module}.${name}`)) found.push(`${module}.${name}`)
      }
    }
  }
  return found
}

/** FR-LANG37: every import of a network module, outside the files allowed to. */
export function findNetworkImports(path: string, content: string): PythonViolation[] {
  if (AMBIENT_NETWORK_FILES.includes(path)) return []
  const violations: PythonViolation[] = []
  const report = (line: number, module: string) =>
    violations.push({
      path,
      reason: `line ${line}: imports the network module "${module}": only ${AMBIENT_NETWORK_FILES.join(', ')} may (ADR 0018, section 8)`,
    })
  for (const statement of lexPython(content).statements) {
    const line = statement[0]?.line ?? 0
    for (const module of networkModules(statement)) report(line, module)
    statement.forEach((token, index) => {
      const argument = statement[index + 2]
      if (
        token.kind === 'name' &&
        DYNAMIC_IMPORTS.has(token.value) &&
        statement[index + 1]?.value === '(' &&
        argument?.kind === 'string' &&
        NETWORK_MODULES.has(stringContent(argument))
      ) {
        report(token.line, stringContent(argument))
      }
    })
  }
  return violations
}

const DIRECT_BASES = new Set([
  'TestCase',
  'IsolatedAsyncioTestCase',
  'unittest.TestCase',
  'unittest.IsolatedAsyncioTestCase',
  'unittest.case.TestCase',
  'unittest.async_case.IsolatedAsyncioTestCase',
])

/** FR-LANG15: a class of a test file whose bases name unittest's test cases directly. */
export function findDirectTestCases(path: string, content: string): PythonViolation[] {
  const violations: PythonViolation[] = []
  for (const statement of lexPython(content).statements) {
    if (statement[0]?.value !== 'class' || statement[2]?.value !== '(') continue
    const name = statement[1]?.value ?? ''
    let depth = 0
    for (let index = 2; index < statement.length; index++) {
      const token = statement[index]
      if (token?.value === '(') depth++
      else if (token?.value === ')') depth--
      if (depth === 0) break
      const previous = statement[index - 1]?.value
      if (depth !== 1 || (previous !== '(' && previous !== ',')) continue
      const base = dottedName(statement, index)
      if (base && DIRECT_BASES.has(base.name)) {
        violations.push({
          path,
          reason: `line ${statement[0]?.line}: test class "${name}" derives from ${base.name} directly: derive from lugos.testing.OfflineTestCase or OfflineAsyncTestCase (ADR 0018, section 6)`,
        })
      }
    }
  }
  return violations
}

/** The `.py` files under `directory`, outside environments, caches and other hidden folders. */
export async function pythonFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && entry.name !== '__pycache__') {
        files.push(...(await pythonFiles(path)))
      }
    } else if (entry.name.endsWith('.py')) files.push(path)
  }
  return files
}

/** Both rules over every Python file under `root/python`, sorted by path. */
export async function scanPythonSources(root: string): Promise<PythonViolation[]> {
  const violations: PythonViolation[] = []
  const paths = (await pythonFiles(join(root, 'python'))).map((file) => relative(root, file))
  for (const path of paths.sort()) {
    const content = await readFile(join(root, path), 'utf8')
    violations.push(...findNetworkImports(path, content))
    if (/^python\/[^/]+\/tests\//.test(path)) violations.push(...findDirectTestCases(path, content))
  }
  return violations
}
