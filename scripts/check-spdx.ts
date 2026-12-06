// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-spdx.ts [root] — exits 1 and lists every violation (FR-7, lugos-8hx),
// the Python and Rust trees included (FR-LANG35).

import { referenceLayout } from './lib/layout.ts'
import { checkLicenceCopies, ignoredPaths, scanTree } from './lib/spdx.ts'
import {
  checkPythonLicenceCopies,
  checkRustLicenceCopies,
  scanPythonTree,
  scanRustTree,
} from './lib/spdx-languages.ts'

const root = process.argv[2] ?? '.'
const ignored = ignoredPaths(process.env.LUGOS_GIT_IGNORED)
const violations = [
  ...(await scanTree(root, ignored)),
  ...(await checkLicenceCopies(referenceLayout(root))),
  ...(await scanPythonTree(root, ignored)),
  ...(await checkPythonLicenceCopies(root)),
  ...(await scanRustTree(root, ignored)),
  ...(await checkRustLicenceCopies(root)),
]

for (const { path, reason } of violations) console.error(`spdx: ${path}: ${reason}`)
console.log(`spdx: ${violations.length} violation(s)`)
process.exitCode = violations.length === 0 ? 0 : 1
