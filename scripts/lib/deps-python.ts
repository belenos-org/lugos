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
//   entry's `python` key (ADR 0018, section 6), and so is every third-party module a file imports
//   (ADR 0029 §9). The entry's `pythonLugos` key adds
//   `@lugos/*` edges for Python alone, where a port needs one the reference does not (ADR 0024 §3:
//   the router of `lugos-ag-ui` imports `lugos.hitl`). Every package's tests may take the offline
//   test cases from lugos.testing, which ADR 0018 section 6 makes their base.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { dottedName, importsOf, lexPython, stringContent } from './python-lexer.ts'
import { tomlTable } from './spdx-languages.ts'

export type PythonViolation = { path: string; reason: string }

/**
 * The only Python files allowed to import a network module (ADR 0018, section 6): the
 * standard-library transport; the module that implements deny_network(), which patches `socket`,
 * as `deny-network.ts` patches the globals in TypeScript; the support module of its tests, which
 * makes the network attempts they refuse; and the loopback HTTP server of the transport's tests
 * (FR-LANG43), which listens on 127.0.0.1 (decisions, 4 Dec, "T5a merged", "M15 T7", "M15 T9a").
 */
export const AMBIENT_NETWORK_FILES: readonly string[] = [
  'python/provider-http/src/lugos/provider_http/_transport/stdlib.py',
  'python/testing/src/lugos/testing/_deny_network.py',
  'python/testing/tests/support/network.py',
  'python/provider-http/tests/support/loopback.py',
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

export type PythonRules = {
  lugos: string[]
  test: string[]
  python: string[]
  /** `@lugos/*` edges of the Python distribution alone, beside `lugos` (ADR 0024 §3). */
  pythonLugos?: string[]
  /** The layers of `src/`, inner to outer, from the TypeScript entry; Python folders are `_<layer>`. */
  layers?: string[]
  /** The layers that stay synchronous and free of ambient time, randomness and I/O. */
  pure?: string[]
  /** The runtime files allowed to read the clock or randomness, as TypeScript paths. */
  ambient?: string[]
}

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
    for (const key of ['pythonLugos', 'layers', 'pure', 'ambient'] as const) {
      if (rules[key] !== undefined) graph[name][key] = stringList(rules[key])
    }
  }
  return graph
}

/** The names the tests of any package may import from lugos.testing (ADR 0018, section 6). */
const OFFLINE_NAMES = new Set(['OfflineTestCase', 'OfflineAsyncTestCase', 'deny_network'])

/** The modules of the standard library, 3.11 to 3.14 (`sys.stdlib_module_names`). */
const STANDARD_MODULES = new Set(
  `
  abc aifc annotationlib antigravity argparse array ast asynchat asyncio asyncore atexit
  audioop base64 bdb binascii bisect builtins bz2 calendar cgi cgitb chunk cmath cmd code
  codecs codeop collections colorsys compileall compression concurrent configparser contextlib
  contextvars copy copyreg cProfile crypt csv ctypes curses dataclasses datetime dbm decimal
  difflib dis distutils doctest email encodings ensurepip enum errno faulthandler fcntl
  filecmp fileinput fnmatch fractions ftplib functools __future__ gc genericpath getopt
  getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib imghdr
  imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging
  lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing
  netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os ossaudiodev
  pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath pprint
  profile pstats pty pwd pyclbr py_compile pydoc pydoc_data pyexpat queue quopri random re
  readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex
  shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_compile
  sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau
  symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap this
  threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle
  turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref
  webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo
`
    .trim()
    .split(/\s+/),
)

/**
 * The third-party module `module` names when no distribution of `listed` is it (ADR 0029 §9), or
 * null: a relative import, lugos, the standard library and a test's own `tests` package pass.
 * A distribution that installs a module of another name needs a table here first.
 */
function unlistedModule(module: string, isTest: boolean, listed: readonly string[]): string | null {
  const name = module.split('.')[0] ?? ''
  if (name === '' || name === 'lugos' || STANDARD_MODULES.has(name)) return null
  if ((isTest && name === 'tests') || listed.includes(name.replaceAll('_', '-'))) return null
  return name
}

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
    const allowed = (target: string) =>
      rules?.lugos.includes(target) === true || rules?.pythonLugos?.includes(target) === true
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
        if (!allowed(target)) {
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
      const content = await readFile(file, 'utf8')
      if (!isTest) violations.push(...findPythonLayerViolations(path, content, rules))
      for (const statement of lexPython(content).statements) {
        const line = statement[0]?.line ?? 0
        for (const { module, names } of importsOf(statement)) {
          const third = unlistedModule(module, isTest, rules.python)
          if (third !== null) {
            violations.push({
              path,
              reason: `line ${line}: imports "${third}", which ${self} does not list in "python" of dependency-graph.json`,
            })
          }
          const segment = /^lugos\.(\w+)/.exec(module)?.[1]
          if (segment === undefined) continue
          const target = graphName(segment)
          if (target === self || allowed(target)) continue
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

// --- Layers, purity and ambient files (ADR 0018, section 8; the rules of deps.ts for Python) ---

/** Modules a pure layer may not import: time, randomness, concurrency and I/O. */
const PURE_MODULES = new Set([
  'asyncio',
  'concurrent',
  'datetime',
  'io',
  'os',
  'random',
  'secrets',
  'subprocess',
  'sys',
  'threading',
  'time',
  'uuid',
])
/** Keywords and builtins a pure layer may not use: it stays synchronous and does no I/O. */
const PURE_KEYWORDS = new Set(['async', 'await'])
const PURE_BUILTINS = new Set(['open', 'print', 'input'])
/** Modules that read the clock or randomness, which the runtime reads only through its ports. */
const AMBIENT_MODULES = new Set(['datetime', 'random', 'secrets', 'time', 'uuid'])
const SOURCE_PATH = /^python\/[^/]+\/src\/lugos\/(\w+)\/(.+)$/

/** The absolute module an import names, from the file's package for a relative one. */
function resolveImport(module: string, filePackage: readonly string[]): string[] {
  const dots = /^\.*/.exec(module)?.[0].length ?? 0
  const rest = module.slice(dots).split('.').filter(Boolean)
  if (dots === 0) return rest
  return [...filePackage.slice(0, filePackage.length - (dots - 1)), ...rest]
}

/** The layer, purity and ambient-file rules of one Python source file (ADR 0018, section 8). */
export function findPythonLayerViolations(
  path: string,
  content: string,
  rules: PythonRules,
): PythonViolation[] {
  const match = SOURCE_PATH.exec(path)
  const layers = rules.layers
  if (!match || !layers) return []
  const [, name = '', inPackage = ''] = match
  const parts = inPackage.split('/')
  const folder = parts.length > 1 ? parts[0] : undefined
  if (folder === undefined) {
    return inPackage === '__init__.py'
      ? []
      : [
          {
            path,
            reason: `${path} is directly under the package but is not __init__.py (rule: layers)`,
          },
        ]
  }
  const folders = layers.map((layer) => `_${layer}`)
  if (!folders.includes(folder)) {
    return [
      { path, reason: `${path} is in no layer folder (${folders.join(', ')}) (rule: layers)` },
    ]
  }
  const inner = folders.slice(0, folders.indexOf(folder) + 1)
  const pure = (rules.pure ?? []).map((layer) => `_${layer}`).includes(folder)
  const ambient = (rules.ambient ?? []).map((file) => `_${file}`.replace(/\.ts$/, '.py'))
  const outsideAmbient = folder === '_runtime' && !ambient.includes(inPackage)
  const filePackage = ['lugos', name, ...parts.slice(0, -1)]
  const found: { line: number; reason: string }[] = []
  for (const statement of lexPython(content).statements) {
    for (const { module } of importsOf(statement)) {
      const line = statement[0]?.line ?? 0
      const target = resolveImport(module, filePackage)
      if (target[0] === 'lugos' && target[1] === name && !inner.includes(target[2] ?? '')) {
        found.push({
          line,
          reason: `line ${line}: imports ${module}, but layer ${folder} may import only ${inner.join(', ')} (rule: layers)`,
        })
      }
      const root = module.startsWith('.') ? '' : (module.split('.')[0] ?? '')
      if (pure && PURE_MODULES.has(root)) {
        found.push({
          line,
          reason: `line ${line}: uses ${root}, forbidden in the pure layer ${folder} (rule: purity)`,
        })
      }
      if (outsideAmbient && AMBIENT_MODULES.has(root)) {
        found.push({
          line,
          reason: `line ${line}: uses ${root} in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)`,
        })
      }
    }
    if (!pure) continue
    statement.forEach((token, index) => {
      if (token.kind !== 'name') return
      const previous = statement[index - 1]?.value
      const called =
        PURE_BUILTINS.has(token.value) &&
        statement[index + 1]?.value === '(' &&
        previous !== '.' &&
        previous !== 'def'
      if (PURE_KEYWORDS.has(token.value) || called) {
        found.push({
          line: token.line,
          reason: `line ${token.line}: uses ${token.value}, forbidden in the pure layer ${folder} (rule: purity)`,
        })
      }
    })
  }
  return found.sort((a, b) => a.line - b.line).map(({ reason }) => ({ path, reason }))
}
