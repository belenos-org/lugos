// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Rust rules of check-deps (ADR 0018, sections 7 and 8), read from the manifests and the
// source text (no cargo needed, so they run in the `check` stage):
// - FR-LANG37: no `std::net` path anywhere in rust/, sources and tests alike. Clippy's
//   disallowed types and methods (rust/clippy.toml, in `rs-check`) refuse a network use however it
//   is imported; this text scan is the second line ADR 0018 asks for.
// - FR-LANG19, graph part: each crate folder `rust/<name>` has the entry `@lugos/<name>` of
//   dependency-graph.json; its `lugos-*` dependencies and `lugos_*` paths are edges of that entry
//   (`lugos`, plus `test` in dev-dependencies and test files); its other dependencies are listed in
//   the entry's `rust` key; the deny-list of async runtimes and network crates holds everywhere.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { DENIED_CRATES } from './licences-rust.ts'
import { lexRust } from './rust-lexer.ts'
import { tomlTable } from './spdx-languages.ts'

export type RustViolation = { path: string; reason: string }
export type RustRules = { lugos: string[]; test: string[]; rust: string[] }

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
  }
  return graph
}

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length

const NET_REASON =
  'uses std::net: no network in rust/; the caller brings the HttpTransport (ADR 0018, section 7)'

/** The lines where a path goes through `std::net`, outside comments and literals. */
export function findStdNet(path: string, content: string): RustViolation[] {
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

type Dependency = { name: string; dev: boolean }

/** The dependencies a Cargo.toml declares, read as text, with whether they are dev-only. */
function manifestDependencies(manifest: string): Dependency[] {
  const found: Dependency[] = []
  let table = ''
  for (const line of manifest.split('\n')) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line)
    if (header) {
      table = header[1]?.trim() ?? ''
      const sub = /(^|\.)((?:dev-|build-)?dependencies)\.("?)([\w-]+)\3$/.exec(table)
      if (sub) found.push({ name: sub[4] ?? '', dev: sub[2] === 'dev-dependencies' })
      continue
    }
    const kind = /(?:^|\.)((?:dev-|build-)?dependencies)$/.exec(table)?.[1]
    if (kind === undefined) continue
    const entry = /^\s*"?([\w-]+)"?\s*(?:\.\s*[\w-]+\s*)?=(.*)$/.exec(line)
    if (!entry) continue
    const renamed = /\bpackage\s*=\s*"([^"]+)"/.exec(entry[2] ?? '')?.[1]
    found.push({ name: renamed ?? entry[1] ?? '', dev: kind === 'dev-dependencies' })
  }
  return found
}

const graphName = (crate: string): string =>
  `@lugos/${crate.replace(/^lugos[-_]/, '').replaceAll('_', '-')}`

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
    for (const { name, dev } of manifestDependencies(manifest)) {
      if (DENIED_CRATES.includes(name)) {
        violations.push({
          path,
          reason: `depends on "${name}", which is on the deny-list of async runtimes and network crates (ADR 0018, section 8)`,
        })
      } else if (name.startsWith('lugos-')) {
        const target = graphName(name)
        if (!rules.lugos.includes(target) && !(dev && rules.test.includes(target))) {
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

  for (const file of await rustFiles(join(root, 'rust'))) {
    const path = relative(root, file)
    const content = await readFile(file, 'utf8')
    violations.push(...findStdNet(path, content))
    const crate = path.split('/')[1] ?? ''
    const rules = crates.get(crate)
    if (rules === undefined || rules === null) continue
    const self = graphName(crate)
    const isTest = /^rust\/[^/]+\/(?:tests|benches)\//.test(path) || path.endsWith('/tests.rs')
    const { code } = lexRust(content)
    const seen = new Set<string>()
    for (const match of code.matchAll(/\blugos_([a-z0-9_]+)\b/g)) {
      const target = graphName(`lugos_${match[1]}`)
      const line = lineAt(code, match.index)
      const key = `${line}:${target}`
      if (target === self || seen.has(key)) continue
      seen.add(key)
      if (rules.lugos.includes(target) || (isTest && rules.test.includes(target))) continue
      violations.push({
        path,
        reason: `line ${line}: uses lugos_${match[1]}: ${edgeReason(self, target)}`,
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
