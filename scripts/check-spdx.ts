// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-spdx.ts [root] — exits 1 and lists every violation (FR-7).
import { scanTree } from './lib/spdx.ts'

const violations = await scanTree(process.argv[2] ?? '.')

for (const { path, reason } of violations) console.error(`spdx: ${path}: ${reason}`)
console.log(`spdx: ${violations.length} violation(s)`)
process.exitCode = violations.length === 0 ? 0 : 1
