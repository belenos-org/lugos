// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Dependency-graph check against dependency-graph.json (ADR 0001, section 7), with the
// in-package architecture of ADR 0003 (section 1) and the agent rules of AGENTS.md (FR-A5).
import { readdir, readFile } from 'node:fs/promises'
import { join, posix, relative, sep } from 'node:path'
import { layoutOf, type Root } from './layout.ts'
import { importSpecifiers, type Token, tokenize } from './lexer.ts'

export type PackageRules = {
  lugos: string[]
  external: string[]
  /** `@lugos/*` packages that only the package's test files may import. */
  test?: string[]
  /** `src/` subfolders, inner to outer. Without it the layer rules are skipped. */
  layers?: string[]
  /** Layers that must stay synchronous and free of ambient time, randomness and I/O. */
  pure?: string[]
  /** Runtime files (relative to `src/`) allowed to read the clock or randomness. */
  ambient?: string[]
}
export type Graph = { packages: Record<string, PackageRules> }
export type Manifest = {
  name?: string
  exports?: unknown
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}
export type SourceFile = { path: string; content: string }
export type WorkspacePackage = { name: string; manifest: Manifest; files: SourceFile[] }
export type GraphViolation = { package: string; reason: string }

const DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const
const OPTIONAL_RULES = ['test', 'layers', 'pure', 'ambient'] as const
const SOURCE_FILE = /\.(?:[cm]?ts|[cm]?js)$/
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage'])
const PURE_FORBIDDEN = [
  'async',
  'await',
  'Promise',
  'fetch',
  'setTimeout',
  'setInterval',
  'queueMicrotask',
  'Date',
  'performance',
  'crypto',
  'globalThis',
]
const AMBIENT_FORBIDDEN = ['Date', 'performance', 'crypto']
const FORBIDDEN_MODULES = new Set(['utils', 'helpers'])
const AMBIENT_REASON = 'in the runtime outside the Clock and IdGen implementations'
const DOUBLES_REASON = 'test doubles exist only for lugos ports (rule: test doubles)'
/** Test-only oracles that patch globals on import: only `*.oracle.test.ts` files may load them. */
const ORACLES = new Set(['@a2ui/agent'])
const ORACLE_FILE = /\.oracle\.test\.ts$/

// --- Reading dependency-graph.json and manifests without type assertions ---

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')
const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((item) => typeof item === 'string')

function parseRules(name: string, value: unknown): PackageRules {
  const list = (field: string): string[] => {
    const item = isRecord(value) ? value[field] : undefined
    if (!isStringArray(item))
      throw new Error(`dependency-graph.json: ${name}.${field} is not a list`)
    return item
  }
  const rules: PackageRules = { lugos: list('lugos'), external: list('external') }
  for (const field of OPTIONAL_RULES) {
    if (isRecord(value) && value[field] !== undefined) rules[field] = list(field)
  }
  return rules
}

/** Validates the parsed content of dependency-graph.json. */
export function parseGraph(value: unknown): Graph {
  if (!isRecord(value) || !isRecord(value.packages)) {
    throw new Error('dependency-graph.json: "packages" is not an object')
  }
  const packages: Record<string, PackageRules> = {}
  for (const [name, rules] of Object.entries(value.packages)) {
    packages[name] = parseRules(name, rules)
  }
  return { packages }
}

function parseManifest(value: unknown): Manifest {
  if (!isRecord(value)) throw new Error('package.json is not an object')
  const manifest: Manifest = {}
  if (typeof value.name === 'string') manifest.name = value.name
  if (value.exports !== undefined) manifest.exports = value.exports
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = value[field]
    if (isStringRecord(dependencies)) manifest[field] = dependencies
  }
  return manifest
}

// --- Package shape ---

/** The package part of a bare specifier: `zod/v4` -> `zod`, `@scope/pkg/sub` -> `@scope/pkg`. */
const packageOf = (specifier: string): string => {
  const [first = '', second = ''] = specifier.split('/')
  return first.startsWith('@') ? `${first}/${second}` : first
}

const lugosName = (specifier: string): { name: string; subpath: string } => {
  const [scope = '', name = '', ...rest] = specifier.split('/')
  return { name: `${scope}/${name}`, subpath: rest.join('/') }
}

const exportsSubpath = (manifest: Manifest | undefined, subpath: string): boolean => {
  const exports = manifest?.exports
  return isRecord(exports) && `./${subpath}` in exports
}

const exportTargets = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  return isRecord(value) ? Object.values(value).flatMap(exportTargets) : []
}

/** Entry points in source form: `./dist/x.js`, `./dist/x.d.ts` or `./src/x.ts` -> `src/x.ts`. */
function entryPoints(manifest: Manifest): Set<string> {
  const entries = new Set<string>()
  for (const target of exportTargets(manifest.exports)) {
    const match = /^\.\/(?:dist|src)\/([^/]+?)(?:\.d)?\.[cm]?[jt]s$/.exec(target)
    if (match) entries.add(`src/${match[1]}.ts`)
  }
  return entries
}

/** The layer folder of a file under `src/`, or undefined for a file directly under `src/`. */
const folderOf = (path: string): string | undefined => {
  const [root, folder, ...rest] = path.split('/')
  return root === 'src' && rest.length > 0 ? folder : undefined
}

const isTestFile = (path: string) => path.startsWith('test/')

// --- Token patterns ---

/** `?.` reads as `.`, and strings compare by content whatever their quotes. */
const signature = (token: Token): string =>
  token.kind === 'string' ? `'${token.value}'` : token.value === '?.' ? '.' : token.value

/** Lines where the token sequence `pattern` starts. */
function linesOf(tokens: readonly Token[], pattern: readonly string[]): number[] {
  const lines: number[] = []
  tokens.forEach((token, index) => {
    const matches = pattern.every((part, offset) => {
      const candidate = tokens[index + offset]
      return candidate !== undefined && signature(candidate) === part
    })
    if (matches) lines.push(token.line)
  })
  return lines
}

/** Whole identifiers from `names`, and the member access `Math.random`, with their lines. */
function ambientUses(tokens: readonly Token[], names: readonly string[]) {
  const uses = tokens
    .filter((token) => token.kind === 'identifier' && names.includes(token.value))
    .map((token) => ({ name: token.value, line: token.line }))
  for (const line of linesOf(tokens, ['Math', '.', 'random']))
    uses.push({ name: 'Math.random', line })
  return uses.sort((a, b) => a.line - b.line)
}

function testDoubles(tokens: readonly Token[]) {
  const uses = [
    ...linesOf(tokens, ['vi', '.', 'mock']).map((line) => ({ what: 'uses vi.mock', line })),
    ...linesOf(tokens, ['mock', '.', 'module']).map((line) => ({ what: 'uses mock.module', line })),
    ...linesOf(tokens, ['vi', '.', 'stubGlobal', '(', "'fetch'"]).map((line) => ({
      what: 'uses vi.stubGlobal(fetch)',
      line,
    })),
    ...linesOf(tokens, ['globalThis', '.', 'fetch', '=']).map((line) => ({
      what: 'assigns globalThis.fetch',
      line,
    })),
  ]
  return uses.sort((a, b) => a.line - b.line)
}

// --- The checks ---

type Report = (reason: string) => void
type Context = {
  name: string
  rules: PackageRules
  manifests: Map<string, Manifest>
  entries: Set<string>
  declared: Set<string>
  report: Report
}

function checkManifest(context: Context, manifest: Manifest) {
  const { rules, report } = context
  for (const field of DEPENDENCY_FIELDS) {
    for (const dependency of Object.keys(manifest[field] ?? {})) {
      const allowed = dependency.startsWith('@lugos/') ? rules.lugos : rules.external
      if (!allowed.includes(dependency)) {
        report(`dependency on ${dependency} is not an allowed edge`)
      }
    }
  }
}

function checkLugosImport(context: Context, path: string, at: string, specifier: string) {
  const { name, rules, manifests, report } = context
  const target = lugosName(specifier)
  if (target.name === name) {
    if (path.startsWith('test/acceptance/')) {
      report(
        `${at} imports ${specifier}, but an acceptance test reaches its own package only through an entry point (rule: acceptance seam)`,
      )
    }
    return
  }
  if (!rules.lugos.includes(target.name)) {
    if (!rules.test?.includes(target.name)) {
      report(`${at} imports ${specifier}, which is not an allowed edge (rule: edges)`)
      return
    }
    if (!isTestFile(path)) {
      report(
        `${at} imports ${specifier}, an edge allowed only in test files (rule: test-only edges)`,
      )
      return
    }
  }
  if (target.subpath && !exportsSubpath(manifests.get(target.name), target.subpath)) {
    report(`${at} imports ${specifier}, which ${target.name} does not export (rule: entry points)`)
  }
}

function checkRelativeImport(context: Context, path: string, at: string, specifier: string) {
  const { rules, entries, report } = context
  const resolved = posix.normalize(posix.join(posix.dirname(path), specifier))
  if (resolved.startsWith('..')) {
    report(`${at} imports ${specifier}, outside its package (rule: edges)`)
    return
  }
  if (
    path.startsWith('test/acceptance/') &&
    resolved.startsWith('src/') &&
    !entries.has(resolved)
  ) {
    report(
      `${at} imports ${specifier}, but an acceptance test reaches its own package only through an entry point (rule: acceptance seam)`,
    )
  }
  const layers = rules.layers
  const from = folderOf(path)
  if (!layers || from === undefined || !layers.includes(from)) return
  const inner = layers.slice(0, layers.indexOf(from) + 1)
  const to = folderOf(resolved)
  if (to === undefined || !inner.includes(to)) {
    report(
      `${at} imports ${specifier}, but layer ${from} may import only ${inner.join(', ')} (rule: layers)`,
    )
  }
}

function checkThirdPartyImport(context: Context, path: string, at: string, specifier: string) {
  // Published code may only import allowed, declared third-party packages.
  // Tests may use the workspace's development tools.
  if (!path.startsWith('src/') || specifier.startsWith('node:')) return
  const dependency = packageOf(specifier)
  if (!context.rules.external.includes(dependency)) {
    context.report(`${at} imports ${specifier}, which is not an allowed edge (rule: edges)`)
  } else if (!context.declared.has(dependency)) {
    context.report(`${at} imports ${specifier}, which package.json does not declare (rule: edges)`)
  }
}

function checkImports(context: Context, path: string, tokens: readonly Token[]) {
  for (const { specifier, line } of importSpecifiers(tokens)) {
    const at = `${path}:${line}`
    if (specifier.startsWith('.')) checkRelativeImport(context, path, at, specifier)
    else if (specifier.startsWith('@lugos/')) checkLugosImport(context, path, at, specifier)
    else checkThirdPartyImport(context, path, at, specifier)
  }
}

function checkPlacement(context: Context, path: string) {
  const { rules, entries, report } = context
  if (!path.startsWith('src/')) return
  const segments = path.split('/')
  const stem = segments.at(-1)?.split('.')[0] ?? ''
  if (FORBIDDEN_MODULES.has(stem) || segments.slice(1, -1).some((s) => FORBIDDEN_MODULES.has(s))) {
    report(`${path} is a utils or helpers module (rule: module names)`)
  }
  const layers = rules.layers
  if (!layers) return
  const folder = folderOf(path)
  if (folder === undefined && !entries.has(path)) {
    report(
      `${path} is directly under src/ but is not an entry point of the exports map (rule: layers)`,
    )
  } else if (folder !== undefined && !layers.includes(folder)) {
    report(`${path} is in no layer folder (${layers.join(', ')}) (rule: layers)`)
  }
}

function checkAmbient(context: Context, path: string, tokens: readonly Token[]) {
  const { rules, report } = context
  const folder = folderOf(path)
  if (folder !== undefined && rules.pure?.includes(folder)) {
    for (const { name, line } of ambientUses(tokens, PURE_FORBIDDEN)) {
      report(`${path}:${line} uses ${name}, forbidden in the pure layer ${folder} (rule: purity)`)
    }
  }
  const ambient = (rules.ambient ?? []).map((file) => `src/${file}`)
  if (folder === 'runtime' && !ambient.includes(path)) {
    for (const { name, line } of ambientUses(tokens, AMBIENT_FORBIDDEN)) {
      report(`${path}:${line} uses ${name} ${AMBIENT_REASON} (rule: ambient time and randomness)`)
    }
  }
}

function checkTestDoubles(path: string, tokens: readonly Token[], report: Report) {
  for (const { what, line } of testDoubles(tokens))
    report(`${path}:${line} ${what}; ${DOUBLES_REASON}`)
}

/** ADR 0006, section 12: an oracle is imported only by a `*.oracle.test.ts` file. */
function checkOracles(path: string, tokens: readonly Token[], report: Report) {
  if (ORACLE_FILE.test(path)) return
  for (const { specifier, line } of importSpecifiers(tokens)) {
    if (!ORACLES.has(packageOf(specifier))) continue
    report(
      `${path}:${line} imports ${specifier}, an oracle that patches globals on import, outside a *.oracle.test.ts file (rule: oracles)`,
    )
  }
}

function checkPackage(context: Context, files: readonly SourceFile[]) {
  for (const { path, content } of files) {
    const tokens = tokenize(content)
    checkPlacement(context, path)
    checkImports(context, path, tokens)
    checkAmbient(context, path, tokens)
    checkOracles(path, tokens, context.report)
    if (isTestFile(path)) checkTestDoubles(path, tokens, context.report)
  }
}

/**
 * Checks packages against the graph: allowed edges, test-only edges, entry points, layers,
 * purity, ambient time and randomness, module names, test doubles and oracles. Example files
 * (paths from the repository root) get the test-double and oracle rules.
 */
export function checkGraph(
  graph: Graph,
  packages: readonly WorkspacePackage[],
  examples: readonly SourceFile[] = [],
): GraphViolation[] {
  const violations: GraphViolation[] = []
  const manifests = new Map(packages.map((p) => [p.name, p.manifest]))

  for (const { name, manifest, files } of packages) {
    const rules = graph.packages[name]
    const report = (reason: string) => violations.push({ package: name, reason })
    if (!rules) {
      report('not listed in dependency-graph.json (a new package needs an ADR)')
      continue
    }
    const declared = new Set(
      DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})),
    )
    const context = { name, rules, manifests, entries: entryPoints(manifest), declared, report }
    checkManifest(context, manifest)
    checkPackage(context, files)
  }
  const reportExample = (reason: string) => violations.push({ package: 'examples', reason })
  for (const { path, content } of examples) {
    const tokens = tokenize(content)
    checkTestDoubles(path, tokens, reportExample)
    checkOracles(path, tokens, reportExample)
  }
  return violations
}

// --- Reading the workspace ---

async function sourceFiles(directory: string, root: string): Promise<SourceFile[]> {
  const files: SourceFile[] = []
  const entries = await readdir(directory, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...(await sourceFiles(absolute, root)))
    } else if (SOURCE_FILE.test(entry.name)) {
      const path = relative(root, absolute).split(sep).join('/')
      files.push({ path, content: await readFile(absolute, 'utf8') })
    }
  }
  return files
}

async function exists(directory: string): Promise<boolean> {
  try {
    await readdir(directory)
    return true
  } catch {
    return false
  }
}

/**
 * Reads every `packages/*` manifest with its source and test files, and the files under
 * `examples/` (dependencies and outputs excluded).
 */
export async function scanWorkspace(
  at: Root,
): Promise<{ packages: WorkspacePackage[]; examples: SourceFile[] }> {
  const root = layoutOf(at).typescript
  const packagesDirectory = join(root, 'packages')
  const packages: WorkspacePackage[] = []
  const entries = await readdir(packagesDirectory, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const directory = join(packagesDirectory, entry.name)
    const manifest = parseManifest(
      JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')),
    )
    packages.push({
      name: manifest.name ?? entry.name,
      manifest,
      files: await sourceFiles(directory, directory),
    })
  }
  const examplesDirectory = join(root, 'examples')
  const examples = (await exists(examplesDirectory))
    ? await sourceFiles(examplesDirectory, root)
    : []
  return { packages, examples }
}
