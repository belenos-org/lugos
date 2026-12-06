// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-readme.ts — type-checks every `ts` block of packages/*/README.md and of
// docs/guides/*.md, and fails naming the file and line (FR-D2, FR-GD2). Build first: blocks
// import @lugos/* from dist.
import { join } from 'node:path'
import { referenceLayout } from './lib/layout.ts'
import { checkReadmes } from './lib/readme.ts'

const root = process.cwd()
const errors = await checkReadmes(referenceLayout(root), {
  outDir: join(root, 'node_modules/.cache/readme-blocks'),
  tsc: join(root, 'node_modules/typescript/bin/tsc'),
})

for (const { readme, line, message } of errors)
  console.error(`readme: ${readme}:${line}: ${message}`)
console.log(`readme: ${errors.length} error(s)`)
process.exitCode = errors.length === 0 ? 0 : 1
