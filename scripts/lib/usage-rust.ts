// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG44 (Rust part), as FR-USE1 for TypeScript: the Rust usage tests (`tests/usage_*.rs` of
// every crate) document the public API. Every item a crate's `lib.rs` re-exports with `pub use`
// is used by one of them, or excluded with a reason in that crate's `tests/usage/exclusions.json`
// (`{ "<name>": "<reason>" }`). The `#[doc(hidden)]` modules are not API and are not counted.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { lexRust } from './rust-lexer.ts'

export type CrateCoverage = {
  crate: string
  used: string[]
  excluded: { name: string; reason: string }[]
  missing: string[]
}

/** One leaf of a `use` tree: its full path and the name it binds (`*` for a glob). */
type Leaf = { path: string[]; local: string }

/** Parses the tree of a `use` statement's tokens from `start`; returns the index after it. */
function useTree(tokens: readonly string[], start: number, prefix: string[], out: Leaf[]): number {
  let at = start
  const path = [...prefix]
  const emit = (alias?: string) => {
    if (path.at(-1) === 'self') path.pop()
    const local = alias ?? path.at(-1)
    if (local !== undefined && local !== '_') out.push({ path, local })
  }
  for (let token = tokens[at]; token !== undefined; token = tokens[at]) {
    if (token === '::') at++
    else if (token === '{') {
      at++
      while (tokens[at] !== undefined && tokens[at] !== '}') {
        at = useTree(tokens, at, path, out)
        if (tokens[at] === ',') at++
      }
      return at + 1
    } else if (token === '*') {
      out.push({ path, local: '*' })
      return at + 1
    } else if (token === 'as') {
      emit(tokens[at + 1])
      return at + 2
    } else if (token === ',' || token === '}') break
    else {
      path.push(token)
      at++
    }
  }
  emit()
  return at
}

const USE = /\buse\s+([^;]+);/g

function leavesOf(statement: string): Leaf[] {
  const tokens = statement.match(/::|[{},*]|[\p{L}_][\p{L}\p{N}_]*/gu) ?? []
  const leaves: Leaf[] = []
  useTree(tokens, 0, [], leaves)
  return leaves
}

/** `code` without the braced body of each `#[doc(hidden)]` module. */
function withoutHiddenModules(code: string): string {
  let result = code
  for (;;) {
    const found = /#\[doc\(hidden\)\]\s*pub\s+mod\s+\w+\s*\{/.exec(result)
    if (found === null) return result
    let depth = 0
    let end = found.index + found[0].length - 1
    for (; end < result.length; end++) {
      if (result[end] === '{') depth++
      else if (result[end] === '}' && --depth === 0) break
    }
    result = result.slice(0, found.index) + result.slice(end + 1)
  }
}

/** The names a crate root re-exports with `pub use`, sorted. */
export function rustExports(source: string): string[] {
  const code = withoutHiddenModules(lexRust(source).code)
  const names = new Set<string>()
  for (const match of code.matchAll(/\bpub\s+use\s+([^;]+);/g)) {
    for (const leaf of leavesOf(match[1] ?? '')) if (leaf.local !== '*') names.add(leaf.local)
  }
  return [...names].sort()
}

/** The items of lugos crates a Rust file uses, by crate path name (`lugos_core`). */
export function rustUses(source: string): Map<string, Set<string>> {
  const code = lexRust(source).code
  const leaves: Leaf[] = []
  for (const match of code.matchAll(USE)) leaves.push(...leavesOf(match[1] ?? ''))
  const rest = code.replace(USE, ' ')
  const identifiers = new Set(rest.match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? [])
  const uses = new Map<string, Set<string>>()
  const add = (crate: string, name: string) => {
    const names = uses.get(crate) ?? new Set<string>()
    names.add(name)
    uses.set(crate, names)
  }
  for (const { path, local } of leaves) {
    const [crate, item] = path
    if (crate === undefined || !crate.startsWith('lugos_')) continue
    if (local === '*' && item === undefined) for (const name of identifiers) add(crate, name)
    else if (item !== undefined && identifiers.has(local)) add(crate, item)
  }
  for (const match of rest.matchAll(/\b(lugos_\w+)\s*::\s*([\p{L}_][\p{L}\p{N}_]*)/gu)) {
    add(match[1] ?? '', match[2] ?? '')
  }
  return uses
}

/** The crate folders under `rust/`, sorted, with their package names. */
function cratesOf(root: string): { folder: string; name: string }[] {
  const base = join(root, 'rust')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'src/lib.rs')))
    .map((entry) => entry.name)
    .sort()
    .map((folder) => {
      const manifest = readFileSync(join(base, folder, 'Cargo.toml'), 'utf8')
      const name = /^name\s*=\s*"([^"]+)"/m.exec(manifest)?.[1] ?? folder
      return { folder, name }
    })
}

/** Checks the Rust usage tests of the tree at `root` (FR-LANG44, Rust part). */
export function checkRustUsage(root: string): {
  ok: boolean
  coverage: CrateCoverage[]
  problems: string[]
} {
  const crates = cratesOf(root)
  const used = new Map<string, Set<string>>()
  for (const { folder } of crates) {
    const tests = join(root, 'rust', folder, 'tests')
    if (!existsSync(tests)) continue
    for (const file of readdirSync(tests).filter((name) => /^usage_.*\.rs$/.test(name))) {
      for (const [crate, names] of rustUses(readFileSync(join(tests, file), 'utf8'))) {
        const all = used.get(crate) ?? new Set<string>()
        for (const name of names) all.add(name)
        used.set(crate, all)
      }
    }
  }
  const coverage: CrateCoverage[] = []
  const problems: string[] = []
  for (const { folder, name } of crates) {
    const lib = `rust/${folder}/src/lib.rs`
    const exclusionsPath = `rust/${folder}/tests/usage/exclusions.json`
    const exclusions: Record<string, unknown> = existsSync(join(root, exclusionsPath))
      ? JSON.parse(readFileSync(join(root, exclusionsPath), 'utf8'))
      : {}
    const usedHere = used.get(name.replace(/-/g, '_')) ?? new Set<string>()
    const row: CrateCoverage = { crate: name, used: [], excluded: [], missing: [] }
    for (const item of rustExports(readFileSync(join(root, lib), 'utf8'))) {
      const reason = exclusions[item]
      if (usedHere.has(item)) row.used.push(item)
      else if (typeof reason === 'string' && reason.trim() !== '')
        row.excluded.push({ name: item, reason })
      else {
        row.missing.push(item)
        problems.push(
          `${lib}: ${name} re-exports ${item}, which no Rust usage test uses and ${exclusionsPath} does not exclude with a reason`,
        )
      }
    }
    coverage.push(row)
  }
  return { ok: problems.length === 0, coverage, problems }
}
