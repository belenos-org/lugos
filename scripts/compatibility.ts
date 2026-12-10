// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/compatibility.ts [--write] — prints docs/compatibility.md as ADR 0023 has it
// generated. With --write, it first moves the reference each port manifest declares to
// conformance/pin.json's commit, then writes the file: a pin move runs it. A published release's
// row keeps the pin it was built at (`RELEASES` in scripts/lib/corpus.ts).
// scripts/test/compatibility.test.ts fails when either is stale.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCompatibility, withReference } from './lib/compatibility.ts'

if (process.argv.includes('--write')) {
  const pin = JSON.parse(readFileSync('conformance/pin.json', 'utf8')).commit as string
  for (const [kind, folder, file] of [
    ['cargo', 'rust', 'Cargo.toml'],
    ['python', 'python', 'pyproject.toml'],
  ] as const) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name, file)
      if (!entry.isDirectory() || !readdirSync(join(folder, entry.name)).includes(file)) continue
      writeFileSync(path, withReference(kind, readFileSync(path, 'utf8'), pin))
    }
  }
  writeFileSync('docs/compatibility.md', await readCompatibility('.'))
} else process.stdout.write(await readCompatibility('.'))
