// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Rust rules of check-deps (ADR 0018, sections 7 and 8), read from the manifests and the
// source text (no cargo needed, so they run in the `check` stage):
// - FR-LANG37: no `std::net` path anywhere in rust/, sources and tests alike. Clippy's
//   disallowed types and methods (rust/clippy.toml, in `rs-check`) refuse a network use however it
//   is imported; this text scan is the second line ADR 0018 asks for.
// - FR-LANG19, graph part: each crate folder `rust/<name>` has the entry `@lugos/<name>` of
//   dependency-graph.json; its `lugos-*` dependencies and `lugos_*` paths are edges of that entry
//   (`lugos`, plus `test` in dev-dependencies and test files), a `lugos_*` name being a crate where
//   Rust reads one, not by its prefix (ADR 0029, Q7 as amended); its other dependencies are listed
//   in the entry's `rust` key; the deny-list of async runtimes and network crates holds everywhere.
// - The in-crate architecture of ADR 0003 (section 1), as for TypeScript (ADR 0018, section 8),
//   from the entry's `layers`, `pure` and `ambient` keys: a file directly under `src/` is `lib.rs`
//   and every other is in a layer folder; a layer file names only its own or inner layers through
//   `crate::` and `super::` paths; a pure layer uses no async, time, randomness or I/O; in the
//   runtime only the `ambient` files (`runtime/clock.ts` read as `runtime/clock.rs`) read the
//   clock or randomness; no `utils` or `helpers` module. Unit-test files (`tests.rs`) are tests.
// - FR-PRT19 (ADR 0021, sections 2 and 6): only `rust/governance/src/runtime/cipher.rs` names
//   `aes_gcm` among the sources, so the cipher's types stay out of every public API; the tests of
//   `lugos-governance` may name it, to check the primitive and recompute ciphertexts.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { DENIED_CRATES, OPTIONAL_NETWORK } from './licences-rust.ts'
import { lexRust } from './rust-lexer.ts'
import { tomlTable } from './spdx-languages.ts'

export type RustViolation = { path: string; reason: string }
export type RustRules = {
  lugos: string[]
  test: string[]
  rust: string[]
  /** `@lugos/*` edges of the Rust crate alone, beside `lugos` (ADR 0029 §4). */
  rustLugos?: string[]
  /** `src/` folders, inner to outer; without it the layer rules are skipped. */
  layers?: string[]
  /** Layers that stay synchronous and free of ambient time, randomness and I/O. */
  pure?: string[]
  /** Runtime files allowed to read the clock or randomness, named as the reference's. */
  ambient?: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** The Rust view of dependency-graph.json: each package's edges and its allowed crates (`rust`). */
export function parseRustGraph(value: unknown): Record<string, RustRules> {
  const packages = isRecord(value) && isRecord(value.packages) ? value.packages : {}
  const graph: Record<string, RustRules> = {}
  for (const [name, rules] of Object.entries(packages)) {
    if (!isRecord(rules)) continue
    graph[name] = {
      lugos: stringList(rules.lugos),
      test: stringList(rules.test),
      rust: stringList(rules.rust),
    }
    for (const key of ['rustLugos', 'layers', 'pure', 'ambient'] as const) {
      if (rules[key] !== undefined) graph[name][key] = stringList(rules[key])
    }
  }
  return graph
}

/** Forbidden in a pure layer: names and `std` modules of async code, time, randomness and I/O. */
const PURE_NAMES = [
  'async',
  'await',
  'Future',
  'futures',
  'SystemTime',
  'Instant',
  'UNIX_EPOCH',
  'RandomState',
]
const PURE_MODULES = ['time', 'fs', 'env', 'thread', 'process']
/** Forbidden in the runtime outside the ambient files: the clock and the randomness source. */
const AMBIENT_NAMES = ['SystemTime', 'Instant', 'UNIX_EPOCH', 'RandomState']
const FORBIDDEN_MODULES = new Set(['utils', 'helpers'])

type Use = { index: number; name: string }

/** Whole identifiers from `names`, and `std::<module>` paths, in source order. */
function forbiddenUses(code: string, names: readonly string[], modules: readonly string[]): Use[] {
  const uses: Use[] = []
  for (const match of code.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    if (names.includes(match[0])) uses.push({ index: match.index, name: match[0] })
  }
  for (const match of code.matchAll(/\bstd\s*::\s*([a-z_]+)\b/g)) {
    const module = match[1] ?? ''
    if (modules.includes(module)) uses.push({ index: match.index, name: `std::${module}` })
  }
  return uses.sort((a, b) => a.index - b.index)
}

/** The module path of a source file: `src/domain/events.rs` is `domain::events`, `mod.rs` its folder. */
function modulePath(source: string): string[] {
  const parts = source.replace(/\.rs$/, '').split('/').slice(1)
  if (parts.at(-1) === 'mod') parts.pop()
  return parts
}

/** The first items of a `{ a::b, c }` group starting at `open`. */
function groupHeads(code: string, open: number): { index: number; name: string }[] {
  const heads: { index: number; name: string }[] = []
  let depth = 0
  let expecting = true
  for (let index = open; index < code.length; index++) {
    const char = code[index] ?? ''
    if (char === '{') {
      depth++
      expecting = depth === 1
    } else if (char === '}') {
      if (--depth === 0) break
    } else if (char === ',' && depth === 1) expecting = true
    else if (expecting && depth === 1 && /[A-Za-z_]/.test(char)) {
      const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(code.slice(index))?.[0] ?? ''
      heads.push({ index, name })
      expecting = false
      index += name.length - 1
    }
  }
  return heads
}

/** The top-level modules a file names through `crate::` and `super::` paths, with their offsets. */
function crateUses(code: string, path: string[]): Use[] {
  const uses: Use[] = []
  for (const match of code.matchAll(
    /(?<![\w$:])(crate|(?:super\s*::\s*)*super)\s*::\s*(\{|[A-Za-z_]\w*)/g,
  )) {
    const supers = match[1] === 'crate' ? path.length : (match[1]?.match(/super/g) ?? []).length
    const base = path.slice(0, Math.max(0, path.length - supers))
    if (base.length > 0) {
      uses.push({ index: match.index, name: base[0] ?? '' })
      continue
    }
    const next = match[2] ?? ''
    if (next !== '{') uses.push({ index: match.index, name: next })
    else {
      for (const head of groupHeads(code, match.index + match[0].length - 1)) {
        uses.push({ index: match.index, name: head.name })
      }
    }
  }
  return uses
}

/** The layer, purity, ambient and module-name rules over one source file of a crate. */
function checkArchitecture(path: string, code: string, rules: RustRules): RustViolation[] {
  const violations: RustViolation[] = []
  const source = path.split('/').slice(2).join('/')
  const segments = source.split('/')
  const stem = (segments.at(-1) ?? '').replace(/\.rs$/, '')
  if ([stem, ...segments.slice(1, -1)].some((part) => FORBIDDEN_MODULES.has(part))) {
    violations.push({ path, reason: 'is a utils or helpers module (rule: module names)' })
  }
  const layers = rules.layers
  if (!layers) return violations
  const folder = segments.length > 2 ? segments[1] : undefined
  if (folder === undefined) {
    if (source !== 'src/lib.rs') {
      violations.push({ path, reason: 'is directly under src/ but is not lib.rs (rule: layers)' })
    }
    return violations
  }
  if (!layers.includes(folder)) {
    violations.push({ path, reason: `is in no layer folder (${layers.join(', ')}) (rule: layers)` })
    return violations
  }
  const found: Use[] = []
  const inner = layers.slice(0, layers.indexOf(folder) + 1)
  for (const { index, name } of crateUses(code, modulePath(source))) {
    if (inner.includes(name)) continue
    found.push({
      index,
      name: `uses crate::${name}, but layer ${folder} may use only ${inner.join(', ')} (rule: layers)`,
    })
  }
  if (stem !== 'tests' && rules.pure?.includes(folder)) {
    for (const { index, name } of forbiddenUses(code, PURE_NAMES, PURE_MODULES)) {
      found.push({
        index,
        name: `uses ${name}, forbidden in the pure layer ${folder} (rule: purity)`,
      })
    }
  }
  const ambient = (rules.ambient ?? []).map((file) => `src/${file.replace(/\.ts$/, '.rs')}`)
  if (stem !== 'tests' && folder === 'runtime' && !ambient.includes(source)) {
    for (const { index, name } of forbiddenUses(code, AMBIENT_NAMES, [])) {
      found.push({
        index,
        name: `uses ${name} in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)`,
      })
    }
  }
  for (const { index, name } of found.sort((a, b) => a.index - b.index)) {
    violations.push({ path, reason: `line ${lineAt(code, index)}: ${name}` })
  }
  return violations
}

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length

const NET_REASON =
  'uses std::net: no network in rust/; the caller brings the HttpTransport (ADR 0018, section 7)'

/**
 * The test files that may use `std::net`: the loopback server that serves the cassettes to the
 * `ureq` transport (ADR 0022, section 5). Clippy's rules are lifted in that file only, by its own
 * `allow` attribute.
 */
export const NETWORK_TEST_FILES: readonly string[] = [
  'rust/provider-http/tests/conformance_ureq_transport.rs',
]

/** The lines where a path goes through `std::net`, outside comments and literals. */
export function findStdNet(path: string, content: string): RustViolation[] {
  if (NETWORK_TEST_FILES.includes(path)) return []
  const { code } = lexRust(content)
  const lines = new Set<number>()
  for (const match of code.matchAll(/\bstd\s*::\s*net\b/g)) lines.add(lineAt(code, match.index))
  for (const match of code.matchAll(/\bstd\s*::\s*\{/g)) {
    let depth = 0
    let end = match.index + match[0].length - 1
    for (; end < code.length; end++) {
      if (code[end] === '{') depth++
      else if (code[end] === '}' && --depth === 0) break
    }
    const group = code.slice(match.index + match[0].length - 1, end + 1)
    if (/[{,]\s*net\b/.test(group)) lines.add(lineAt(code, match.index))
  }
  return [...lines]
    .sort((a, b) => a - b)
    .map((line) => ({ path, reason: `line ${line}: ${NET_REASON}` }))
}

/** The one source file of rust/ that may name `aes_gcm` (ADR 0021, section 6). */
export const CIPHER_MODULE = 'rust/governance/src/runtime/cipher.rs'

const CIPHER_REASON = `names aes_gcm: only ${CIPHER_MODULE} seals and opens, so no public API holds the cipher's types (ADR 0021, section 6)`

/** The lines where a file other than the cipher module or a governance test names `aes_gcm`. */
export function findCipherUse(path: string, content: string): RustViolation[] {
  if (path === CIPHER_MODULE || path.startsWith('rust/governance/tests/')) return []
  const { code } = lexRust(content)
  const lines = new Set<number>()
  for (const match of code.matchAll(/\baes_gcm\b/g)) lines.add(lineAt(code, match.index))
  return [...lines]
    .sort((a, b) => a - b)
    .map((line) => ({ path, reason: `line ${line}: ${CIPHER_REASON}` }))
}

type Dependency = { name: string; dev: boolean; optional: boolean }

/**
 * The dependencies a Cargo.toml declares, read as text, with whether they are dev-only and
 * whether they are optional (`optional = true`, inline or in their own table).
 */
function manifestDependencies(manifest: string): Dependency[] {
  const found: Dependency[] = []
  let table = ''
  let own: Dependency | undefined
  for (const line of manifest.split('\n')) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line)
    if (header) {
      table = header[1]?.trim() ?? ''
      const sub = /(^|\.)((?:dev-|build-)?dependencies)\.("?)([\w-]+)\3$/.exec(table)
      own = sub
        ? { name: sub[4] ?? '', dev: sub[2] === 'dev-dependencies', optional: false }
        : undefined
      if (own) found.push(own)
      continue
    }
    if (own) {
      if (/^\s*optional\s*=\s*true\b/.test(line)) own.optional = true
      const renamed = /^\s*package\s*=\s*"([^"]+)"/.exec(line)?.[1]
      if (renamed !== undefined) own.name = renamed
      continue
    }
    const kind = /(?:^|\.)((?:dev-|build-)?dependencies)$/.exec(table)?.[1]
    if (kind === undefined) continue
    const entry = /^\s*"?([\w-]+)"?\s*(?:\.\s*[\w-]+\s*)?=(.*)$/.exec(line)
    if (!entry) continue
    const renamed = /\bpackage\s*=\s*"([^"]+)"/.exec(entry[2] ?? '')?.[1]
    const optional = /\boptional\s*=\s*true\b/.test(entry[2] ?? '')
    found.push({ name: renamed ?? entry[1] ?? '', dev: kind === 'dev-dependencies', optional })
  }
  return found
}

const graphName = (crate: string): string =>
  `@lugos/${crate.replace(/^lugos[-_]/, '').replaceAll('_', '-')}`

/**
 * The `lugos_*` names Rust reads as crates: first in a path or in a `use` tree, or after
 * `extern crate`. A function, a macro, a type or a variable may bear such a name and is none. A
 * local module at the start of a path is taken for a crate: telling them apart needs the compiler.
 */
function lugosCrates(code: string): Use[] {
  const uses: Use[] = []
  let rest = code
  for (const statement of code.matchAll(/\buse\b(?!\s*<)[^;]*;/g)) {
    const { index: start, 0: text } = statement
    rest = rest.slice(0, start) + ' '.repeat(text.length) + rest.slice(start + text.length)
    // Whether the next name starts a path, and whether one did where each open group began.
    let first = true
    const groups: boolean[] = []
    for (const { index, 0: token } of text.slice(3).matchAll(/[{},]|\w+/g)) {
      if (token === '{') groups.push(first)
      else if (token === '}') groups.pop()
      else if (token === ',') first = groups.at(-1) ?? true
      else {
        if (first && token.startsWith('lugos_'))
          uses.push({ index: start + 3 + index, name: token })
        first = false
      }
    }
  }
  for (const { index, 0: name } of rest.matchAll(/\blugos_[a-z0-9_]+\b/g)) {
    const before = rest.slice(Math.max(0, index - 80), index)
    const after = rest.slice(index + name.length, index + name.length + 80)
    // `name::<` gives a function its type arguments; `::` touching a name or `>` continues a path.
    const startsPath = /^\s*::(?!\s*<)/.test(after) && !/[\w>]::\s*$/.test(before)
    if (startsPath || /\bextern\s+crate\s+$/.test(before)) uses.push({ index, name })
  }
  return uses.sort((a, b) => a.index - b.index)
}

const edgeReason = (from: string, to: string) =>
  `${from} may not depend on ${to} (dependency-graph.json)`

/** Every `.rs` file under `directory`, outside hidden folders and `target/`. */
async function rustFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && entry.name !== 'target')
        files.push(...(await rustFiles(path)))
    } else if (entry.name.endsWith('.rs')) files.push(path)
  }
  return files
}

/** The `@lugos/*` edges of a crate: the reference's, and Rust's own (ADR 0029 §4). */
const edges = (rules: RustRules): readonly string[] => [...rules.lugos, ...(rules.rustLugos ?? [])]

/** Both rules over `root/rust`, sorted by path. */
export async function scanRust(
  root: string,
  graph: Readonly<Record<string, RustRules>>,
): Promise<RustViolation[]> {
  const violations: RustViolation[] = []
  const crates = new Map<string, RustRules | null>()
  const entries = await readdir(join(root, 'rust'), { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'target') continue
    const path = `rust/${entry.name}/Cargo.toml`
    const manifest = await readFile(join(root, path), 'utf8').catch(() => null)
    if (manifest === null || tomlTable(manifest, 'package').length === 0) continue
    const self = graphName(entry.name)
    const rules = graph[self] ?? null
    crates.set(entry.name, rules)
    if (rules === null) {
      violations.push({
        path,
        reason: `crate folder "${entry.name}" has no entry ${self} in dependency-graph.json`,
      })
      continue
    }
    for (const { name, dev, optional } of manifestDependencies(manifest)) {
      // ADR 0022, section 5: `ureq` behind the feature of provider-http, and nowhere else.
      const behindFeature =
        `lugos-${entry.name}` === OPTIONAL_NETWORK.dependent &&
        name === OPTIONAL_NETWORK.name &&
        optional &&
        !dev
      if (DENIED_CRATES.includes(name) && !behindFeature) {
        violations.push({
          path,
          reason: `depends on "${name}", which is on the deny-list of async runtimes and network crates (ADR 0018, section 8)`,
        })
      } else if (name.startsWith('lugos-')) {
        const target = graphName(name)
        if (!edges(rules).includes(target) && !(dev && rules.test.includes(target))) {
          violations.push({ path, reason: `depends on "${name}": ${edgeReason(self, target)}` })
        }
      } else if (!rules.rust.includes(name)) {
        violations.push({
          path,
          reason: `depends on "${name}", which ${self} does not list in "rust" of dependency-graph.json`,
        })
      }
    }
  }

  const files = await rustFiles(join(root, 'rust'))
  for (const file of files) {
    const path = relative(root, file)
    const content = await readFile(file, 'utf8')
    violations.push(...findStdNet(path, content))
    violations.push(...findCipherUse(path, content))
    const crate = path.split('/')[1] ?? ''
    const rules = crates.get(crate)
    if (rules === undefined || rules === null) continue
    const self = graphName(crate)
    const isTest = /^rust\/[^/]+\/(?:tests|benches)\//.test(path) || path.endsWith('/tests.rs')
    const { code } = lexRust(content)
    if (/^rust\/[^/]+\/src\//.test(path)) violations.push(...checkArchitecture(path, code, rules))
    const seen = new Set<string>()
    for (const { index, name } of lugosCrates(code)) {
      const target = graphName(name)
      const line = lineAt(code, index)
      const key = `${line}:${target}`
      if (target === self || seen.has(key)) continue
      seen.add(key)
      if (edges(rules).includes(target) || (isTest && rules.test.includes(target))) continue
      violations.push({
        path,
        reason: `line ${line}: uses ${name}: ${edgeReason(self, target)}`,
      })
    }
  }
  return violations
    .map((violation, index) => ({ violation, index }))
    .sort((a, b) =>
      a.violation.path < b.violation.path
        ? -1
        : a.violation.path > b.violation.path
          ? 1
          : a.index - b.index,
    )
    .map(({ violation }) => violation)
}
