// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun corpus-writer.ts <runs folder> <out folder> — the TypeScript writer of the data
// corpus (ADR 0023, Q5). `scripts/corpus-write.ts` copies this folder of scripts beside a scratch
// install of a published release, so that `@lugos/*` resolves to that release; this program then
// runs the writing part of each run case of `<runs folder>` (`<case>/resume.json`) up to its
// interrupt, kill point or abort through `writeRecord`, and writes the record the release's run
// store then holds (and the conversation) to `<out folder>/<case>/`. Exits 1 if a case fails.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalize } from './canonical.ts'
import { type RunSetup, writeRecord } from './runs.ts'

const [runs, out] = process.argv.slice(2)
if (runs === undefined || out === undefined) {
  console.error('corpus-writer: name the runs folder and the out folder')
  process.exit(2)
}
let failures = 0
for (const name of readdirSync(runs).sort()) {
  const setup: RunSetup = JSON.parse(readFileSync(join(runs, name, 'resume.json'), 'utf8'))
  try {
    const written = await writeRecord(setup)
    mkdirSync(join(out, name), { recursive: true })
    writeFileSync(join(out, name, 'record.json'), `${canonicalize(written.record)}\n`)
    if (written.conversation !== undefined) {
      writeFileSync(join(out, name, 'conversation.json'), `${canonicalize(written.conversation)}\n`)
    }
    console.log(`corpus-writer: ${name}`)
  } catch (error) {
    console.error(`corpus-writer: ${name} failed (${String(error)})`)
    failures++
  }
}
process.exitCode = failures === 0 ? 0 : 1
