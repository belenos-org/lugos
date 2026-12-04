// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG44 (ADR 0018, section 8), Python part: every name of a package's `__all__` is used by a
// usage test of that package (`python/<package>/tests/usage/`) or listed with a reason in its
// `tests/usage/exclusions.json`, a JSON object from names to reasons. A name is used when a usage
// test imports it from the package (`from lugos.tools import define_tool`) or reads it from the
// imported package (`tools.define_tool`), and uses it outside the import.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importsOf, lexPython, type PyStatement, stringContent } from './python-lexer.ts'

export type PythonUsageRow = {
  package: string
  used: string[]
  excluded: { name: string; reason: string }[]
  missing: string[]
}

const moduleOf = (directory: string) => `lugos.${directory.replace(/-/g, '_')}`

/** The Python package folders under `python/`: those with a `pyproject.toml`. */
function packagesOf(root: string): string[] {
  const base = join(root, 'python')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'pyproject.toml')))
    .map((entry) => entry.name)
    .sort()
}

/** The names of the `__all__` list of a module's source. */
export function allNames(source: string): string[] {
  for (const statement of lexPython(source).statements) {
    if (statement[0]?.value === '__all__' && statement[1]?.value === '=') {
      return statement.filter((token) => token.kind === 'string').map(stringContent)
    }
  }
  return []
}

/** The `.py` files under `folder`, sorted. */
function usageFiles(folder: string): string[] {
  if (!existsSync(folder)) return []
  const files: string[] = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) files.push(...usageFiles(path))
    else if (entry.name.endsWith('.py')) files.push(path)
  }
  return files.sort()
}

/** The names of `module` that a usage source uses outside its imports. */
function usesIn(source: string, module: string): Set<string> {
  const used = new Set<string>()
  const names = new Map<string, string>()
  const aliases = new Set<string>()
  const plain: PyStatement[] = []
  for (const statement of lexPython(source).statements) {
    const imports = importsOf(statement)
    if (imports.length === 0) plain.push(statement)
    for (const { module: from, names: bound } of imports) {
      if (from !== module) continue
      for (const { name, alias } of bound) {
        if (statement[0]?.value === 'from') names.set(alias, name)
        else aliases.add(alias)
      }
    }
  }
  for (const statement of plain) {
    statement.forEach((token, index) => {
      if (token.kind !== 'name' || statement[index - 1]?.value === '.') return
      const name = names.get(token.value)
      if (name !== undefined) used.add(name)
      const member = statement[index + 2]
      if (
        aliases.has(token.value) &&
        statement[index + 1]?.value === '.' &&
        member?.kind === 'name'
      ) {
        used.add(member.value)
      }
    })
  }
  return used
}

/** The export coverage of each Python package's usage tests, and the problems found. */
export function checkPythonUsage(root: string): { rows: PythonUsageRow[]; problems: string[] } {
  const rows: PythonUsageRow[] = []
  const problems: string[] = []
  for (const directory of packagesOf(root)) {
    const pkg = `python/${directory}`
    const module = moduleOf(directory)
    const init = join(root, pkg, 'src', ...module.split('.'), '__init__.py')
    const exported = existsSync(init) ? allNames(readFileSync(init, 'utf8')) : []
    const used = new Set<string>()
    for (const file of usageFiles(join(root, pkg, 'tests', 'usage'))) {
      for (const name of usesIn(readFileSync(file, 'utf8'), module)) used.add(name)
    }
    const exclusionsPath = join(root, pkg, 'tests', 'usage', 'exclusions.json')
    const exclusions: Record<string, unknown> = existsSync(exclusionsPath)
      ? JSON.parse(readFileSync(exclusionsPath, 'utf8'))
      : {}
    const row: PythonUsageRow = { package: pkg, used: [], excluded: [], missing: [] }
    for (const name of [...exported].sort()) {
      const reason = exclusions[name]
      if (used.has(name)) row.used.push(name)
      else if (typeof reason === 'string' && reason.trim() !== '') {
        row.excluded.push({ name, reason })
      } else {
        row.missing.push(name)
        problems.push(
          `${pkg}: ${name} is in __all__ but no usage test under ${pkg}/tests/usage uses it, and tests/usage/exclusions.json gives no reason`,
        )
      }
    }
    for (const name of Object.keys(exclusions).sort()) {
      if (!exported.includes(name)) {
        problems.push(
          `${pkg}: tests/usage/exclusions.json excludes ${name}, which is not in __all__`,
        )
      }
    }
    rows.push(row)
  }
  return { rows, problems }
}
