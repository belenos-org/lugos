// SPDX-License-Identifier: CECILL-C
// Every source file starts with the CeCILL-C SPDX header; every manifest declares CECILL-C.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

export const SPDX_HEADER = '// SPDX-License-Identifier: CECILL-C'
const SOURCE_EXTENSIONS = /\.(?:[cm]?ts|[cm]?js)$/
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'coverage'])

export type SpdxViolation = { path: string; reason: string }

export function checkSourceHeader(path: string, content: string): SpdxViolation | null {
  const lines = content.split('\n')
  const first = lines[0]?.startsWith('#!') ? lines[1] : lines[0]
  return first?.trimEnd() === SPDX_HEADER
    ? null
    : { path, reason: `first line must be "${SPDX_HEADER}"` }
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

/** Checks every source file and package.json under `root`, outside dependencies and outputs. */
export async function scanTree(root: string): Promise<SpdxViolation[]> {
  const violations: SpdxViolation[] = []
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) await visit(absolute)
        continue
      }
      const path = relative(root, absolute)
      let violation: SpdxViolation | null = null
      if (entry.name === 'package.json') {
        violation = checkManifest(path, await readFile(absolute, 'utf8'))
      } else if (SOURCE_EXTENSIONS.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        violation = checkSourceHeader(path, await readFile(absolute, 'utf8'))
      }
      if (violation) violations.push(violation)
    }
  }
  await visit(root)
  return violations
}
