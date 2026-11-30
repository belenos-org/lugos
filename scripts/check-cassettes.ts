// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-cassettes.ts [root] — exits 1 and names every committed cassette that
// holds a key-like string (FR-K5). The values themselves are never printed.
import { checkCassettes } from './lib/cassettes.ts'

const violations = await checkCassettes(process.argv[2] ?? '.')

for (const { path, lines } of violations) {
  console.error(`cassettes: ${path}: key-like string on line(s) ${lines.join(', ')}`)
}
console.log(`cassettes: ${violations.length} violation(s)`)
process.exitCode = violations.length === 0 ? 0 : 1
