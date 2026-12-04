// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Python rules of check-deps (ADR 0018, sections 6 and 8), read from the source text:
// - FR-LANG37: only the standard-library transport imports a network module, in sources and
//   tests alike (the suite runs with no network; a test reaches a server only through it);
// - FR-LANG15: a test class derives from lugos.testing's OfflineTestCase or OfflineAsyncTestCase,
//   whose tearDown checks the suite-wide network denial, never from unittest's directly;
// - FR-LANG7, graph part: each package folder `python/<name>` has the entry `@lugos/<name>` of
//   dependency-graph.json; its `lugos-*` runtime dependencies and `lugos.*` imports are edges of
//   that entry (`lugos`, plus `test` in its tests); its other runtime dependencies are listed in the
//   entry's `python` key (none so far, ADR 0018, section 6). Every package's tests may take the
//   offline test cases from lugos.testing, which ADR 0018 section 6 makes their base.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { dottedName, importsOf, lexPython, stringContent } from './python-lexer.ts'
import { tomlTable } from './spdx-languages.ts'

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

export type PythonRules = { lugos: string[]; test: string[]; python: string[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** The Python view of dependency-graph.json: each package's edges and its allowed distributions. */
export function parsePythonGraph(value: unknown): Record<string, PythonRules> {
  const packages = isRecord(value) && isRecord(value.packages) ? value.packages : {}
  const graph: Record<string, PythonRules> = {}
  for (const [name, rules] of Object.entries(packages)) {
    if (!isRecord(rules)) continue
    graph[name] = {
      lugos: stringList(rules.lugos),
      test: stringList(rules.test),
      python: stringList(rules.python),
    }
  }
  return graph
}

/** The names the tests of any package may import from lugos.testing (ADR 0018, section 6). */
const OFFLINE_NAMES = new Set(['OfflineTestCase', 'OfflineAsyncTestCase', 'deny_network'])

/** The distribution names of `[project] dependencies`, read as text (no TOML parser). */
export function projectDependencies(pyproject: string): string[] {
  const table = tomlTable(pyproject, 'project').join('\n')
  const array = /^\s*dependencies\s*=\s*\[([^\]]*)\]/m.exec(table)?.[1] ?? ''
  return [...array.matchAll(/["']\s*([A-Za-z0-9][A-Za-z0-9._-]*)/g)].map((match) =>
    (match[1] ?? '').toLowerCase().replace(/[._]/g, '-'),
  )
}

const graphName = (name: string): string =>
  `@lugos/${name.replace(/^lugos[-_.]/, '').replace(/_/g, '-')}`
const edgeReason = (from: string, to: string) =>
  `${from} may not depend on ${to} (dependency-graph.json)`

/** FR-LANG7: every package folder, its runtime dependencies and its lugos imports, by path. */
export async function scanPythonGraph(
  root: string,
  graph: Readonly<Record<string, PythonRules>>,
): Promise<PythonViolation[]> {
  const violations: PythonViolation[] = []
  const entries = await readdir(join(root, 'python'), { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const manifestPath = `python/${entry.name}/pyproject.toml`
    const manifest = await readFile(join(root, manifestPath), 'utf8').catch(() => null)
    if (manifest === null) continue
    const self = graphName(entry.name)
    const rules = graph[self]
    if (rules === undefined) {
      violations.push({
        path: manifestPath,
        reason: `package folder "${entry.name}" has no entry ${self} in dependency-graph.json`,
      })
      continue
    }
    for (const name of projectDependencies(manifest)) {
      if (name.startsWith('lugos-')) {
        const target = graphName(name)
        if (!rules.lugos.includes(target)) {
          violations.push({
            path: manifestPath,
            reason: `depends on "${name}": ${edgeReason(self, target)}`,
          })
        }
      } else if (!rules.python.includes(name)) {
        violations.push({
          path: manifestPath,
          reason: `depends on "${name}", which ${self} does not list in "python" of dependency-graph.json`,
        })
      }
    }
    const files = await pythonFiles(join(root, 'python', entry.name))
    for (const file of files.sort()) {
      const path = relative(root, file)
      const isTest = path.startsWith(`python/${entry.name}/tests/`)
      for (const statement of lexPython(await readFile(file, 'utf8')).statements) {
        const line = statement[0]?.line ?? 0
        for (const { module, names } of importsOf(statement)) {
          const segment = /^lugos\.(\w+)/.exec(module)?.[1]
          if (segment === undefined) continue
          const target = graphName(segment)
          if (target === self || rules.lugos.includes(target)) continue
          if (isTest && rules.test.includes(target)) continue
          const offline =
            isTest &&
            module === 'lugos.testing' &&
            statement[0]?.value === 'from' &&
            names.every(({ name }) => OFFLINE_NAMES.has(name))
          if (offline) continue
          const what =
            isTest && module === 'lugos.testing' && statement[0]?.value === 'from'
              ? `${names.map(({ name }) => name).join(', ')} from lugos.testing`
              : module
          const why =
            target === '@lugos/testing' && isTest
              ? '; its tests take only the offline test cases (ADR 0018, section 6)'
              : ''
          violations.push({
            path,
            reason: `line ${line}: imports ${what}: ${edgeReason(self, target)}${why}`,
          })
        }
      }
    }
  }
  return violations.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
