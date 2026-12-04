// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG35 (ADR 0018, section 8): the SPDX headers of every Python and Rust file, the licence of
// every pyproject.toml and Cargo.toml and the licence copies of every Python and Rust package. `spdx.ts` keeps the TypeScript
// rules; the paths git ignores (environments, caches) are skipped as `scanTree` skips them.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pythonPackageDirectories, rustCrateDirectories } from './size-languages.ts'
import { LICENCE_FILES, type SpdxViolation } from './spdx.ts'

export const PY_COPYRIGHT_HEADER =
  '# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors'
export const PY_SPDX_HEADER = '# SPDX-License-Identifier: CECILL-C'

/** Python files: the copyright line, then the licence line, after a shebang if there is one. */
export function checkPythonSource(path: string, content: string): SpdxViolation | null {
  const lines = content.split('\n')
  const start = lines[0]?.startsWith('#!') ? 1 : 0
  return lines[start]?.trimEnd() === PY_COPYRIGHT_HEADER &&
    lines[start + 1]?.trimEnd() === PY_SPDX_HEADER
    ? null
    : { path, reason: `must start with "${PY_COPYRIGHT_HEADER}" then "${PY_SPDX_HEADER}"` }
}

/** The lines of one table of a TOML text (`[project]`), read as text: no TOML parser. */
export function tomlTable(content: string, table: string): string[] {
  const lines: string[] = []
  let inside = false
  for (const line of content.split('\n')) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line)
    if (header) inside = header[1]?.trim() === table
    else if (inside) lines.push(line)
  }
  return lines
}

/** A pyproject.toml declares `license = "CECILL-C"` (PEP 639) in its `[project]` table. */
export function checkPyproject(path: string, content: string): SpdxViolation | null {
  const declared = tomlTable(content, 'project').some((line) =>
    /^\s*license\s*=\s*(["'])CECILL-C\1\s*(?:#.*)?$/.test(line),
  )
  return declared ? null : { path, reason: 'must declare license = "CECILL-C" in [project]' }
}

const isIgnored = (path: string, ignored: readonly string[]): boolean =>
  ignored.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry))

/** Every `.py` file and `pyproject.toml` under `root/python`, outside the `ignored` paths. */
export async function scanPythonTree(
  root: string,
  ignored: readonly string[] = [],
): Promise<SpdxViolation[]> {
  const violations: SpdxViolation[] = []
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      const path = relative(root, absolute)
      if (entry.isDirectory()) {
        if (entry.name !== '__pycache__' && !isIgnored(`${path}/`, ignored)) await visit(absolute)
        continue
      }
      if (isIgnored(path, ignored)) continue
      if (entry.name.endsWith('.py')) {
        const violation = checkPythonSource(path, await readFile(absolute, 'utf8'))
        if (violation) violations.push(violation)
      } else if (entry.name === 'pyproject.toml') {
        const violation = checkPyproject(path, await readFile(absolute, 'utf8'))
        if (violation) violations.push(violation)
      }
    }
  }
  await visit(join(root, 'python'))
  return violations
}

const readOrNull = (path: string): Promise<Buffer | null> => readFile(path).catch(() => null)

/**
 * Each Python package (a folder of `python/` with a pyproject.toml) holds byte-identical copies
 * of the root licence texts and lists them in `license-files`, so every wheel carries them.
 */
export async function checkPythonLicenceCopies(root: string): Promise<SpdxViolation[]> {
  const violations: SpdxViolation[] = []
  const originals = new Map<string, Buffer>()
  for (const name of LICENCE_FILES) {
    const original = await readOrNull(join(root, name))
    if (original) originals.set(name, original)
    else violations.push({ path: name, reason: 'is missing at the root' })
  }
  if (violations.length > 0) return violations

  for (const directory of await pythonPackageDirectories(root)) {
    for (const [name, original] of originals) {
      const path = `python/${directory}/${name}`
      const copy = await readOrNull(join(root, path))
      if (!copy) violations.push({ path, reason: `is missing: copy ${name} from the root` })
      else if (!copy.equals(original)) {
        violations.push({ path, reason: `differs from the root ${name}: copy it again` })
      }
    }
    const manifest = `python/${directory}/pyproject.toml`
    const project = tomlTable(await readFile(join(root, manifest), 'utf8'), 'project').join('\n')
    const files = /^\s*license-files\s*=\s*\[([^\]]*)\]/m.exec(project)?.[1] ?? ''
    if (
      !LICENCE_FILES.every((name) => new RegExp(`["']${name.replace('.', '\\.')}["']`).test(files))
    ) {
      violations.push({
        path: manifest,
        reason: `license-files must list ${LICENCE_FILES.map((name) => `"${name}"`).join(' and ')}`,
      })
    }
  }
  return violations
}

export const RS_COPYRIGHT_HEADER =
  '// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors'
export const RS_SPDX_HEADER = '// SPDX-License-Identifier: CECILL-C'

/** Rust files: the copyright line, then the licence line, before anything else. */
export function checkRustSource(path: string, content: string): SpdxViolation | null {
  const lines = content.split('\n')
  return lines[0]?.trimEnd() === RS_COPYRIGHT_HEADER && lines[1]?.trimEnd() === RS_SPDX_HEADER
    ? null
    : { path, reason: `must start with "${RS_COPYRIGHT_HEADER}" then "${RS_SPDX_HEADER}"` }
}

const LICENSE_LINE = /^\s*license\s*=\s*(["'])CECILL-C\1\s*(?:#.*)?$/

/**
 * A crate's Cargo.toml declares `license = "CECILL-C"` in `[package]`, literally (ADR 0018,
 * FR-LANG19); a workspace's, which has no `[package]`, in `[workspace.package]`.
 */
export function checkCargoManifest(path: string, content: string): SpdxViolation | null {
  const isCrate = /^\s*\[package\]\s*(?:#.*)?$/m.test(content)
  const table = isCrate ? 'package' : 'workspace.package'
  return tomlTable(content, table).some((line) => LICENSE_LINE.test(line))
    ? null
    : { path, reason: `must declare license = "CECILL-C" in [${table}]` }
}

/** Every `.rs` file and Cargo.toml under `root/rust`, outside the `ignored` paths and hidden folders. */
export async function scanRustTree(
  root: string,
  ignored: readonly string[] = [],
): Promise<SpdxViolation[]> {
  const violations: SpdxViolation[] = []
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      const path = relative(root, absolute)
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !isIgnored(`${path}/`, ignored)) await visit(absolute)
        continue
      }
      if (isIgnored(path, ignored)) continue
      if (entry.name.endsWith('.rs')) {
        const violation = checkRustSource(path, await readFile(absolute, 'utf8'))
        if (violation) violations.push(violation)
      } else if (entry.name === 'Cargo.toml') {
        const violation = checkCargoManifest(path, await readFile(absolute, 'utf8'))
        if (violation) violations.push(violation)
      }
    }
  }
  await visit(join(root, 'rust'))
  return violations
}

/**
 * Each crate (a folder of `rust/` whose Cargo.toml has a `[package]`) holds byte-identical copies
 * of the root licence texts; `cargo package` ships every file of the crate folder.
 */
export async function checkRustLicenceCopies(root: string): Promise<SpdxViolation[]> {
  const directories = await rustCrateDirectories(root)
  if (directories.length === 0) return []
  const violations: SpdxViolation[] = []
  const originals = new Map<string, Buffer>()
  for (const name of LICENCE_FILES) {
    const original = await readOrNull(join(root, name))
    if (original) originals.set(name, original)
    else violations.push({ path: name, reason: 'is missing at the root' })
  }
  if (violations.length > 0) return violations
  for (const directory of directories) {
    for (const [name, original] of originals) {
      const path = `rust/${directory}/${name}`
      const copy = await readOrNull(join(root, path))
      if (!copy) violations.push({ path, reason: `is missing: copy ${name} from the root` })
      else if (!copy.equals(original)) {
        violations.push({ path, reason: `differs from the root ${name}: copy it again` })
      }
    }
  }
  return violations
}
