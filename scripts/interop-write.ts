// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/interop-write.ts <python|rust> — the writing half of the `interop` stage
// (ADR 0018, section 8): empties `conformance/out/<language>/runs/`, then reruns only that
// language's run writers (`scripts/lib/interop.ts`), which write the records the reference then
// resumes. With no writer in the tree it writes nothing and passes. Exits 1 if a writer fails.
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { LANGUAGES, outOf, writersOf } from './lib/interop.ts'

const language = LANGUAGES.find((known) => known === process.argv[2])
if (language === undefined) {
  console.error(`interop-write: name one language: ${LANGUAGES.join(', ')}`)
  process.exit(2)
}
const root = process.cwd()
rmSync(join(root, outOf(language)), { recursive: true, force: true })
const writers = writersOf(root, language)
if (writers.length === 0) console.log(`interop-write: no ${language} run writer in the tree yet`)
let failures = 0
for (const { file, cwd, command } of writers) {
  console.log(`interop-write: ${file}`)
  const [program = '', ...args] = command
  const result = spawnSync(program, args, { cwd: join(root, cwd), stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`interop-write: ${file} failed (exit ${result.status})`)
    failures++
  }
}
process.exitCode = failures === 0 ? 0 : 1
