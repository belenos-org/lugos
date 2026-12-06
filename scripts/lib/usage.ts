// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE1 and FR-USE2 (plan.md, M10): the usage tests in `packages/*/test/usage/` document the
// public API. Every export of every entry point, as the committed `api/` snapshot declares it, is
// used by at least one usage test or excluded with a reason in that package's
// `test/usage/exclusions.json`; and a usage test imports lugos only through an entry point, never
// through a relative path or a `src/` path, as an application does.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { layoutOf, type Root } from './layout.ts'
import { type Token, tokenize } from './lexer.ts'
import { exportedNames, splitSnapshot } from './reachability.ts'

export type EntryCoverage = {
  package: string
  entry: string
  used: string[]
  excluded: { name: string; reason: string }[]
  missing: string[]
}
export type UsageViolation = { file: string; line: number; import: string }
/** The exports one usage file uses, as `<specifier> <name>`, sorted. */
export type FileUses = { file: string; uses: string[] }
export type UsageResult = {
  ok: boolean
  coverage: EntryCoverage[]
  violations: UsageViolation[]
  files: FileUses[]
}

type Binding = { imported: string; local: string }
type ImportStatement = {
  specifier: string
  line: number
  bindings: Binding[]
  namespace?: string
  /** Token indexes of the statement, which do not count as uses. */
  from: number
  to: number
}

type Package = { directory: string; name: string; entries: Map<string, string> }

function packagesOf(root: string): Package[] {
  const directory = join(root, 'packages')
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(directory, entry.name, 'package.json')),
    )
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const manifest = JSON.parse(readFileSync(join(directory, name, 'package.json'), 'utf8'))
      const entries = new Map<string, string>()
      const exports: unknown = manifest.exports
      if (typeof exports === 'object' && exports !== null) {
        for (const [key, target] of Object.entries(exports as Record<string, unknown>)) {
          const types = (target as { types?: unknown } | null)?.types
          if (typeof types === 'string') entries.set(key, types.replace(/^\.\/(?:dist\/)?/, ''))
        }
      }
      if (entries.size === 0) entries.set('.', 'index.d.ts')
      return { directory: name, name: String(manifest.name), entries }
    })
}

function usageFiles(root: string, pkg: string): string[] {
  const files: string[] = []
  const visit = (relative: string) => {
    const absolute = join(root, relative)
    if (!existsSync(absolute)) return
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`
      if (entry.isDirectory()) visit(path)
      else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(path)
    }
  }
  visit(`packages/${pkg}/test/usage`)
  return files.sort()
}

const isPunctuator = (token: Token | undefined, value: string) =>
  token?.kind === 'punctuator' && token.value === value
const isWord = (token: Token | undefined, value: string) =>
  token?.kind === 'identifier' && token.value === value

/**
 * A re-export `export * [as name] from '…'` or `export [type] { … } from '…'` starting at
 * `index`, or undefined. It is an import for FR-USE2; it uses no name, since a usage test that
 * re-exports does not show the export at work.
 */
function reExportAt(tokens: readonly Token[], index: number): ImportStatement | undefined {
  let cursor = index + 1
  if (isWord(tokens[cursor], 'type')) cursor += 1
  if (isPunctuator(tokens[cursor], '*')) {
    cursor += 1
    if (isWord(tokens[cursor], 'as')) cursor += 2
  } else if (isPunctuator(tokens[cursor], '{')) {
    while (cursor < tokens.length && !isPunctuator(tokens[cursor], '}')) cursor += 1
    cursor += 1
  } else return undefined
  const specifier = tokens[cursor + 1]
  if (!isWord(tokens[cursor], 'from') || specifier?.kind !== 'string') return undefined
  return {
    specifier: specifier.value,
    line: tokens[index]?.line ?? 0,
    bindings: [],
    from: index,
    to: cursor + 1,
  }
}

/**
 * A dynamic import `import('…')` with a literal specifier at `index`, or undefined. When its
 * result is assigned to a name (`const demo = await import('…')`), that name is a namespace whose
 * member uses count. Limit: names taken by destructuring the result, or read from it any other
 * way, are not counted as uses; the import itself is still checked.
 */
function dynamicImportAt(tokens: readonly Token[], index: number): ImportStatement | undefined {
  const specifier = tokens[index + 2]
  if (!isPunctuator(tokens[index + 1], '(') || specifier?.kind !== 'string') return undefined
  const statement: ImportStatement = {
    specifier: specifier.value,
    line: tokens[index]?.line ?? 0,
    bindings: [],
    from: index,
    to: index + 2,
  }
  let before = index - 1
  if (isWord(tokens[before], 'await')) before -= 1
  const name = tokens[before - 1]
  const declaration = tokens[before - 2]
  if (
    isPunctuator(tokens[before], '=') &&
    name?.kind === 'identifier' &&
    (isWord(declaration, 'const') || isWord(declaration, 'let') || isWord(declaration, 'var'))
  )
    statement.namespace = name.value
  return statement
}

/** The import statements of a module, with their bindings: static, dynamic and re-exports. */
function importsOf(tokens: readonly Token[]): ImportStatement[] {
  const found: ImportStatement[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const start = tokens[index]
    if (isPunctuator(tokens[index - 1], '.')) continue
    if (isWord(start, 'export')) {
      const reExport = reExportAt(tokens, index)
      if (reExport !== undefined) {
        found.push(reExport)
        index = reExport.to
      }
      continue
    }
    if (!isWord(start, 'import')) continue
    const next = tokens[index + 1]
    if (isPunctuator(next, '(')) {
      const dynamic = dynamicImportAt(tokens, index)
      if (dynamic !== undefined) {
        found.push(dynamic)
        index = dynamic.to
      }
      continue
    }
    if (isPunctuator(next, '.')) continue
    if (next?.kind === 'string') {
      found.push({
        specifier: next.value,
        line: start?.line ?? 0,
        bindings: [],
        from: index,
        to: index + 1,
      })
      continue
    }
    const statement: ImportStatement = {
      specifier: '',
      line: start?.line ?? 0,
      bindings: [],
      from: index,
      to: index,
    }
    let cursor = index + 1
    if (isWord(tokens[cursor], 'type') && !isWord(tokens[cursor + 1], 'from')) cursor += 1
    while (cursor < tokens.length) {
      const token = tokens[cursor]
      if (isWord(token, 'from') && tokens[cursor + 1]?.kind === 'string') {
        statement.specifier = tokens[cursor + 1]?.value ?? ''
        statement.to = cursor + 1
        break
      }
      if (isPunctuator(token, '*') && isWord(tokens[cursor + 1], 'as')) {
        const namespace = tokens[cursor + 2]?.value
        if (namespace !== undefined) statement.namespace = namespace
        cursor += 3
        continue
      }
      if (isPunctuator(token, '{')) {
        cursor += 1
        while (cursor < tokens.length && !isPunctuator(tokens[cursor], '}')) {
          if (
            isWord(tokens[cursor], 'type') &&
            tokens[cursor + 1]?.kind === 'identifier' &&
            !isPunctuator(tokens[cursor + 1], ',')
          ) {
            if (!isPunctuator(tokens[cursor + 1], '}') && !isWord(tokens[cursor + 1], 'as'))
              cursor += 1
          }
          const imported = tokens[cursor]
          if (imported?.kind === 'identifier' || imported?.kind === 'string') {
            let local = imported.value
            if (isWord(tokens[cursor + 1], 'as')) {
              local = tokens[cursor + 2]?.value ?? local
              cursor += 2
            }
            statement.bindings.push({ imported: imported.value, local })
          }
          cursor += 1
          if (isPunctuator(tokens[cursor], ',')) cursor += 1
        }
        cursor += 1
        continue
      }
      if (token?.kind === 'identifier')
        statement.bindings.push({ imported: 'default', local: token.value })
      cursor += 1
    }
    if (statement.specifier !== '') found.push(statement)
    index = statement.to
  }
  return found
}

/** The names of `pkg` (as exported) that a module uses, by entry point. */
function usesIn(tokens: readonly Token[], imports: readonly ImportStatement[]) {
  const inside = (index: number) =>
    imports.some((statement) => index >= statement.from && index <= statement.to)
  const counts = new Map<string, number>()
  tokens.forEach((token, index) => {
    if (token.kind !== 'identifier' || inside(index)) return
    if (isPunctuator(tokens[index - 1], '.')) {
      const object = tokens[index - 2]
      if (object?.kind === 'identifier') {
        const key = `${object.value}.${token.value}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      return
    }
    counts.set(token.value, (counts.get(token.value) ?? 0) + 1)
  })
  const used = new Map<string, Set<string>>()
  const add = (specifier: string, name: string) => {
    const names = used.get(specifier) ?? new Set<string>()
    names.add(name)
    used.set(specifier, names)
  }
  for (const statement of imports) {
    for (const binding of statement.bindings) {
      if ((counts.get(binding.local) ?? 0) > 0) add(statement.specifier, binding.imported)
    }
    if (statement.namespace !== undefined) {
      for (const key of counts.keys()) {
        if (key.startsWith(`${statement.namespace}.`))
          add(statement.specifier, key.slice(statement.namespace.length + 1))
      }
    }
  }
  return used
}

function exclusionsOf(root: string, pkg: string): Record<string, Record<string, unknown>> {
  const path = join(root, 'packages', pkg, 'test/usage/exclusions.json')
  if (!existsSync(path)) return {}
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** Checks the usage tests of the repository at `root` (FR-USE1, FR-USE2). */
export function checkUsage(at: Root): UsageResult {
  const root = layoutOf(at).typescript
  const packages = packagesOf(root)
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  const used = new Map<string, Set<string>>()
  const violations: UsageViolation[] = []
  const files: FileUses[] = []

  const directories = existsSync(join(root, 'packages'))
    ? readdirSync(join(root, 'packages'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : []
  for (const directory of directories) {
    for (const file of usageFiles(root, directory)) {
      const tokens = tokenize(readFileSync(join(root, file), 'utf8'))
      const imports = importsOf(tokens)
      for (const statement of imports) {
        const { specifier } = statement
        const scoped = /^(@lugos\/[^/]+)(?:\/(.*))?$/.exec(specifier)
        let allowed =
          !specifier.startsWith('.') &&
          !specifier.startsWith('/') &&
          !/(^|\/)src(\/|$)/.test(specifier)
        if (allowed && scoped !== null) {
          const target = byName.get(scoped[1] ?? '')
          const entry = scoped[2] === undefined ? '.' : `./${scoped[2]}`
          allowed = target?.entries.has(entry) === true
        }
        if (!allowed) violations.push({ file, line: statement.line, import: specifier })
      }
      const uses: string[] = []
      for (const [specifier, names] of usesIn(tokens, imports)) {
        const all = used.get(specifier) ?? new Set<string>()
        for (const name of names) all.add(name)
        used.set(specifier, all)
        if (specifier.startsWith('@lugos/'))
          for (const name of names) uses.push(`${specifier} ${name}`)
      }
      files.push({ file, uses: uses.sort() })
    }
  }

  const coverage: EntryCoverage[] = []
  for (const pkg of packages) {
    const snapshot = join(root, 'api', `${pkg.directory}.d.ts`)
    if (!existsSync(snapshot)) continue
    const files = splitSnapshot(readFileSync(snapshot, 'utf8'))
    const exclusions = exclusionsOf(root, pkg.directory)
    for (const [entry, declarations] of pkg.entries) {
      const specifier = entry === '.' ? pkg.name : `${pkg.name}/${entry.slice(2)}`
      const usedHere = used.get(specifier) ?? new Set<string>()
      const reasons = exclusions[entry] ?? {}
      const row: EntryCoverage = { package: pkg.name, entry, used: [], excluded: [], missing: [] }
      for (const name of exportedNames(files, declarations)) {
        const reason = reasons[name]
        if (usedHere.has(name)) row.used.push(name)
        else if (typeof reason === 'string' && reason.trim() !== '')
          row.excluded.push({ name, reason })
        else row.missing.push(name)
      }
      coverage.push(row)
    }
  }
  const ok = violations.length === 0 && coverage.every((row) => row.missing.length === 0)
  return { ok, coverage, violations, files }
}
