// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-API1 (ADR 0013, section 1): every type named by a declaration an entry point exports is
// itself exported by that entry point. It reads emitted declarations with the repository's
// lexer, because TypeScript 7 publishes its compiler API only as `unstable/`. It is not a type
// checker: it resolves top-level names through imports and exports between the package's own
// declaration files, and ignores other packages.
import { posix } from 'node:path'
import { type Token, tokenize } from './lexer.ts'

export type DeclarationSource = { path: string; content: string }
export type UnreachableType = { package: string; entry: string; declaration: string; type: string }

/** A declaration of the package: `name` as declared in `file`. */
type Ref = { file: string; name: string }
type Binding = { specifier: string; name: string }
type Module = {
  /** Top-level declarations by name; overloads and merged declarations give several bodies. */
  declarations: Map<string, Token[][]>
  /** Local names bound by imports: `name` is the imported name, `*` for a namespace. */
  imports: Map<string, Binding>
  /** Exported names bound to a local name. */
  localExports: Map<string, string>
  /** Exported names re-exported from another module. */
  reExports: Map<string, Binding>
  starExports: string[]
}

const DECLARATION_KEYWORDS = new Set([
  'type',
  'interface',
  'class',
  'function',
  'const',
  'let',
  'var',
  'enum',
  'namespace',
])
const MODIFIERS = new Set(['export', 'declare', 'default', 'abstract', 'async'])
const BLOCK_KEYWORDS = new Set(['interface', 'class', 'enum', 'namespace'])
const OPEN = new Set(['{', '(', '['])
const CLOSE = new Set(['}', ')', ']'])

/** Splits a committed `api/<package>.d.ts` back into its files, at each `// <path>` line. */
export function splitSnapshot(snapshot: string): DeclarationSource[] {
  const files: DeclarationSource[] = []
  let current: DeclarationSource | null = null
  for (const line of snapshot.replace(/\r\n?/g, '\n').split('\n')) {
    const header = /^\/\/ (\S+\.d\.[cm]?ts)$/.exec(line)
    if (header?.[1] !== undefined) {
      current = { path: header[1], content: '' }
      files.push(current)
    } else if (current !== null) current.content += `${line}\n`
  }
  return files
}

/** The declaration file of each `exports` entry, relative to `dist/`; `index.d.ts` if none. */
export function entryPointsOf(manifest: unknown): string[] {
  const exports = (manifest as { exports?: unknown } | null)?.exports
  if (typeof exports !== 'object' || exports === null) return ['index.d.ts']
  const entries: string[] = []
  for (const target of Object.values(exports as Record<string, unknown>)) {
    const types = (target as { types?: unknown } | null)?.types
    if (typeof types === 'string') entries.push(types.replace(/^\.\/(?:dist\/)?/, ''))
  }
  return entries.length > 0 ? entries : ['index.d.ts']
}

/** Splits tokens into top-level statements. */
function statements(tokens: readonly Token[]): Token[][] {
  const result: Token[][] = []
  let current: Token[] = []
  let depth = 0
  for (const token of tokens) {
    current.push(token)
    if (token.kind !== 'punctuator') continue
    if (OPEN.has(token.value)) depth += 1
    else if (CLOSE.has(token.value)) {
      depth -= 1
      if (depth === 0 && token.value === '}' && BLOCK_KEYWORDS.has(keywordOf(current) ?? '')) {
        result.push(current)
        current = []
      }
    } else if (token.value === ';' && depth === 0) {
      result.push(current)
      current = []
    }
  }
  if (current.length > 0) result.push(current)
  return result
}

/** The declaring keyword of a statement; `export type { … }` and `export type *` declare nothing. */
function keywordOf(statement: readonly Token[]): string | undefined {
  for (const [index, token] of statement.entries()) {
    if (token.kind !== 'identifier') return undefined
    if (MODIFIERS.has(token.value)) continue
    if (!DECLARATION_KEYWORDS.has(token.value)) return undefined
    const next = statement[index + 1]
    return next?.kind === 'identifier' ? token.value : undefined
  }
  return undefined
}

/** The names of a `{ a, type b as c }` clause starting at `start`: [imported, local] pairs. */
function clause(statement: readonly Token[], start: number): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  let names: string[] = []
  for (let index = start + 1; index < statement.length; index += 1) {
    const token = statement[index]
    if (token === undefined || (token.kind === 'punctuator' && token.value === '}')) break
    if (token.kind === 'punctuator' && token.value === ',') {
      if (names.length > 0) pairs.push(pairOf(names))
      names = []
    } else if (token.kind === 'identifier') names.push(token.value)
  }
  if (names.length > 0) pairs.push(pairOf(names))
  return pairs
}

function pairOf(names: readonly string[]): [string, string] {
  const words = names[0] === 'type' && names.length > 1 ? names.slice(1) : names
  const imported = words[0] ?? ''
  return [imported, words[1] === 'as' ? (words[2] ?? imported) : imported]
}

function specifierOf(statement: readonly Token[]): string | undefined {
  const from = statement.findIndex((token) => token.kind === 'identifier' && token.value === 'from')
  const next = from === -1 ? undefined : statement[from + 1]
  return next?.kind === 'string' ? next.value : undefined
}

function parse(content: string): Module {
  const module: Module = {
    declarations: new Map(),
    imports: new Map(),
    localExports: new Map(),
    reExports: new Map(),
    starExports: [],
  }
  for (const statement of statements(tokenize(content))) {
    const first = statement[0]
    if (first?.kind !== 'identifier') continue
    const brace = statement.findIndex((token) => token.kind === 'punctuator' && token.value === '{')
    const specifier = specifierOf(statement)
    if (first.value === 'import') {
      if (specifier === undefined) continue
      if (brace !== -1) {
        for (const [imported, local] of clause(statement, brace))
          module.imports.set(local, { specifier, name: imported })
      }
      const star = statement.findIndex((token) => token.value === '*')
      const alias = star === -1 ? undefined : statement[star + 2]
      if (alias?.kind === 'identifier') module.imports.set(alias.value, { specifier, name: '*' })
      continue
    }
    const keyword = keywordOf(statement)
    if (first.value === 'export' && keyword === undefined) {
      if (statement[1]?.value === '*' && specifier !== undefined) {
        module.starExports.push(specifier)
      } else if (brace !== -1) {
        for (const [inner, outer] of clause(statement, brace)) {
          if (specifier === undefined) module.localExports.set(outer, inner)
          else module.reExports.set(outer, { specifier, name: inner })
        }
      }
      continue
    }
    if (keyword === undefined) continue
    const at = statement.findIndex((token) => token.value === keyword)
    const name = statement[at + 1]
    if (name?.kind !== 'identifier') continue
    module.declarations.set(name.value, [...(module.declarations.get(name.value) ?? []), statement])
    if (first.value === 'export') module.localExports.set(name.value, name.value)
  }
  return module
}

/** The declaration file a relative specifier names, or null for another package. */
function resolve(from: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const joined = posix.normalize(posix.join(posix.dirname(from), specifier))
  return joined.replace(/\.(?:d\.)?[cm]?[jt]s$/, '').concat('.d.ts')
}

const key = (ref: Ref): string => `${ref.file}#${ref.name}`

/** Resolves what each declaration file exports, through re-exports and `export *`. */
function exportTable(files: readonly DeclarationSource[]) {
  const modules = new Map(files.map((source) => [source.path, parse(source.content)]))

  const exportsCache = new Map<string, Map<string, Ref>>()
  const exportsOf = (file: string, seen: ReadonlySet<string> = new Set()): Map<string, Ref> => {
    const cached = exportsCache.get(file)
    if (cached !== undefined) return cached
    const result = new Map<string, Ref>()
    const module = modules.get(file)
    if (module === undefined || seen.has(file)) return result
    const inner = new Set([...seen, file])
    for (const target of module.starExports) {
      const resolved = resolve(file, target)
      if (resolved === null) continue
      for (const [name, ref] of exportsOf(resolved, inner))
        if (name !== 'default') result.set(name, ref)
    }
    for (const [outer, binding] of module.reExports) {
      const resolved = resolve(file, binding.specifier)
      const ref = resolved === null ? undefined : exportsOf(resolved, inner).get(binding.name)
      if (ref !== undefined) result.set(outer, ref)
    }
    for (const [outer, local] of module.localExports) {
      const ref = bindingOf(file, local, inner)
      if (ref !== undefined) result.set(outer, ref)
    }
    exportsCache.set(file, result)
    return result
  }
  const bindingOf = (file: string, name: string, seen: ReadonlySet<string> = new Set()) => {
    const module = modules.get(file)
    if (module === undefined) return undefined
    if (module.declarations.has(name)) return { file, name }
    const imported = module.imports.get(name)
    if (imported === undefined || imported.name === '*') return undefined
    const resolved = resolve(file, imported.specifier)
    return resolved === null ? undefined : exportsOf(resolved, seen).get(imported.name)
  }
  return { modules, exportsOf, bindingOf }
}

/** The names an entry point exports, values and types alike, sorted. */
export function exportedNames(files: readonly DeclarationSource[], entry: string): string[] {
  return [...exportTable(files).exportsOf(entry).keys()].sort()
}

/**
 * Names each type that a declaration exported by an entry point refers to, when the type is
 * declared in the package but that entry point does not export it, sorted by entry and name.
 */
export function unreachableTypes(
  pkg: string,
  files: readonly DeclarationSource[],
  entries: readonly string[],
): UnreachableType[] {
  const { modules, exportsOf, bindingOf } = exportTable(files)
  const findings: UnreachableType[] = []
  for (const entry of entries) {
    const exported = exportsOf(entry)
    const allowed = new Set([...exported.values()].map(key))
    for (const [name, ref] of [...exported].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const reported = new Set<string>()
      for (const body of modules.get(ref.file)?.declarations.get(ref.name) ?? []) {
        for (const referenced of referencedNames(body)) {
          const target = bindingOf(ref.file, referenced)
          if (target === undefined || allowed.has(key(target)) || reported.has(key(target)))
            continue
          reported.add(key(target))
          findings.push({ package: pkg, entry, declaration: name, type: target.name })
        }
      }
    }
  }
  return findings
}

/**
 * Identifiers used as names of other declarations: not property, method or member names, and
 * not a computed key `[symbol]:`, which brands a type with a symbol callers must not forge.
 */
function referencedNames(body: readonly Token[]): string[] {
  const names: string[] = []
  const isPunctuator = (token: Token | undefined, value: string) =>
    token?.kind === 'punctuator' && token.value === value
  body.forEach((token, index) => {
    if (token.kind !== 'identifier') return
    const previous = body[index - 1]
    const next = body[index + 1]
    const after = body[index + 2]
    if (isPunctuator(previous, '.') || isPunctuator(previous, '?.')) return
    if (
      isPunctuator(previous, '[') &&
      isPunctuator(next, ']') &&
      (isPunctuator(after, ':') || isPunctuator(after, '?'))
    )
      return
    if (next?.kind === 'punctuator') {
      if (next.value === ':' || next.value === '(') return
      if (next.value === '?' && after?.kind === 'punctuator' && after.value === ':') return
    }
    names.push(token.value)
  })
  return names
}
