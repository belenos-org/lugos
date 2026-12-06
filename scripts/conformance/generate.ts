// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Writes the data of the cross-language suite under `conformance/` (ADR 0018, section 4). With
// `--check`, compares instead of writing and fails naming each stale, missing or extra file.
import { join } from 'node:path'
import { referenceLayout } from '../lib/layout.ts'
import { compareFiles, generateFiles, PIN, writeFiles } from './fixtures.ts'

const root = referenceLayout(join(import.meta.dirname, '../..'))
const check = process.argv.includes('--check')
const files = await generateFiles(root)
if (check) {
  const problems = await compareFiles(root, files)
  for (const problem of problems) console.error(`conformance: ${problem}`)
  if (problems.length > 0) process.exit(1)
  console.log(`conformance: ${files.size} files up to date (pin ${PIN})`)
} else {
  await writeFiles(root, files)
  console.log(`conformance: wrote ${files.size} files (pin ${PIN})`)
}
