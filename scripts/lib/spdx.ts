// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Every source file starts with the REUSE copyright line, then the CeCILL-C SPDX header; every
// manifest declares CECILL-C; every package ships byte-identical copies of the licence texts.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { layoutOf, type Root } from './layout.ts'

export const SPDX_HEADER = '// SPDX-License-Identifier: CECILL-C'
/** Decided on 2026-11-30 at 11:05: cecill.info asks for copyright notices "a minima" (Art. 6.4). */
export const COPYRIGHT_HEADER =
  '// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors'
/** The CeCILL-C texts every npm archive carries (Art. 5.3.1 and 5.3.2, lugos-8hx). */
export const LICENCE_FILES = ['LICENSE', 'LICENSE.fr'] as const
const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'coverage'])

export type SpdxViolation = { path: string; reason: string }

/** The index of the first header line: 1 after a shebang, else 0. */
const headerStart = (lines: readonly string[]): number => (lines[0]?.startsWith('#!') ? 1 : 0)

/**
 * Emitted files under `dist` (see dist.ts): the licence line first, or right after the copyright
 * line, which tsc keeps in emitted JS.
 */
export function checkSourceHeader(path: string, content: string): SpdxViolation | null {
  const lines = content.split('\n')
  const start = headerStart(lines)
  const licence = lines[start]?.trimEnd() === COPYRIGHT_HEADER ? start + 1 : start
  return lines[licence]?.trimEnd() === SPDX_HEADER
    ? null
    : { path, reason: `first line must be "${SPDX_HEADER}"` }
}

/** Source files: the copyright line, then the licence line, after a shebang if there is one. */
export function checkSourceFile(path: string, content: string): SpdxViolation | null {
  const lines = content.split('\n')
  const start = headerStart(lines)
  return lines[start]?.trimEnd() === COPYRIGHT_HEADER && lines[start + 1]?.trimEnd() === SPDX_HEADER
    ? null
    : { path, reason: `must start with "${COPYRIGHT_HEADER}" then "${SPDX_HEADER}"` }
}

/** Returns `content` with both header lines, inserting only what is missing; idempotent. */
export function addCopyright(content: string): string {
  const lines = content.split('\n')
  const start = headerStart(lines)
  if (lines[start]?.trimEnd() === COPYRIGHT_HEADER) return content
  const inserted =
    lines[start]?.trimEnd() === SPDX_HEADER ? [COPYRIGHT_HEADER] : [COPYRIGHT_HEADER, SPDX_HEADER]
  if (content === '') return `${inserted.join('\n')}\n`
  lines.splice(start, 0, ...inserted)
  return lines.join('\n')
}

export function checkManifest(path: string, content: string): SpdxViolation | null {
  try {
    const manifest = JSON.parse(content) as { license?: unknown }
    if (manifest.license === 'CECILL-C') return null
  } catch {
    return { path, reason: 'is not valid JSON' }
  }
  return { path, reason: 'must declare "license": "CECILL-C"' }
}

/**
 * The paths git ignores, from the list the host's git wrote (`git ls-files --others --ignored
 * --exclude-standard --directory`, one path per line, folders ending with `/`). The containers
 * have no git, so `ci-local.sh` passes the list in `LUGOS_GIT_IGNORED`; without it nothing is
 * skipped, and the scan stays as strict as before.
 */
export function ignoredPaths(list: string | undefined): string[] {
  return (list ?? '').split('\n').filter((line) => line !== '')
}

/** Whether `path` is an ignored file or lies under an ignored folder. */
const isIgnored = (path: string, ignored: readonly string[]): boolean =>
  ignored.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry))

type CheckedFile = { path: string; kind: 'manifest' | 'source' }

/** Every source file and package.json under `root`, outside dependencies and outputs. */
async function checkedFiles(root: string, ignored: readonly string[] = []): Promise<CheckedFile[]> {
  const files: CheckedFile[] = []
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        // An ignored folder is never opened: it may not even be readable (another container's worktree).
        const folder = `${relative(root, absolute)}/`
        if (!SKIPPED_DIRECTORIES.has(entry.name) && !isIgnored(folder, ignored))
          await visit(absolute)
        continue
      }
      const path = relative(root, absolute)
      if (isIgnored(path, ignored)) continue
      if (entry.name === 'package.json') files.push({ path, kind: 'manifest' })
      else if (SOURCE_EXTENSIONS.test(entry.name)) files.push({ path, kind: 'source' })
    }
  }
  await visit(root)
  return files
}

/**
 * Checks every source file and package.json under `root`, outside dependencies and outputs and
 * outside the `ignored` paths (`ignoredPaths`).
 */
export async function scanTree(
  root: string,
  ignored: readonly string[] = [],
): Promise<SpdxViolation[]> {
  const violations: SpdxViolation[] = []
  for (const { path, kind } of await checkedFiles(root, ignored)) {
    const content = await readFile(join(root, path), 'utf8')
    const violation =
      kind === 'manifest' ? checkManifest(path, content) : checkSourceFile(path, content)
    if (violation) violations.push(violation)
  }
  return violations
}

/** Adds the copyright line to every source file scanTree checks; returns the changed paths. */
export async function copyrightTree(root: string): Promise<string[]> {
  const changed: string[] = []
  for (const { path, kind } of await checkedFiles(root)) {
    if (kind !== 'source') continue
    const content = await readFile(join(root, path), 'utf8')
    const stamped = addCopyright(content)
    if (stamped === content) continue
    await writeFile(join(root, path), stamped)
    changed.push(path)
  }
  return changed.sort()
}

const readOrNull = (path: string): Promise<Buffer | null> => readFile(path).catch(() => null)

/** lugos-8hx: each package under `root/packages` packs byte-identical copies of the root texts. */
export async function checkLicenceCopies(at: Root): Promise<SpdxViolation[]> {
  const { repository: root, typescript } = layoutOf(at)
  const violations: SpdxViolation[] = []
  const originals = new Map<string, Buffer>()
  for (const name of LICENCE_FILES) {
    const original = await readOrNull(join(root, name))
    if (original) originals.set(name, original)
    else violations.push({ path: name, reason: 'is missing at the root' })
  }
  if (violations.length > 0) return violations

  const packages = await readdir(join(typescript, 'packages'), { withFileTypes: true }).catch(
    () => [],
  )
  const directories = packages.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  for (const directory of directories.sort()) {
    const manifest = await readOrNull(join(typescript, 'packages', directory, 'package.json'))
    if (!manifest) continue
    for (const [name, original] of originals) {
      const path = `packages/${directory}/${name}`
      const copy = await readOrNull(join(typescript, path))
      if (!copy) violations.push({ path, reason: `is missing: copy ${name} from the root` })
      else if (!copy.equals(original)) {
        violations.push({ path, reason: `differs from the root ${name}: copy it again` })
      }
    }
    const parsed: unknown = JSON.parse(manifest.toString('utf8'))
    const files =
      typeof parsed === 'object' && parsed !== null && 'files' in parsed ? parsed.files : null
    if (Array.isArray(files) && !LICENCE_FILES.every((name) => files.includes(name))) {
      violations.push({
        path: `packages/${directory}/package.json`,
        reason: `"files" must list ${LICENCE_FILES.map((name) => `"${name}"`).join(' and ')}`,
      })
    }
  }
  return violations
}
