// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/release-set.ts [--write] — prints the Python distributions and Rust crates a
// release publishes, each held package with its reasons (scripts/lib/release-set.ts). With
// --write, it rewrites the release-set blocks of docs/releasing.md: the lists, their counts and
// the commands that build and publish exactly them. scripts/test/release-set.test.ts fails when
// those blocks are stale. It publishes nothing.
import { readFileSync, writeFileSync } from 'node:fs'
import { readReleaseSet, releaseBlocks, withReleaseBlocks } from './lib/release-set.ts'

const python = await readReleaseSet('.', 'python')
const rust = await readReleaseSet('.', 'rust')
for (const set of [python, rust]) {
  console.log(`${set.language}: ${set.publish.length} of ${set.members}: ${set.publish.join(' ')}`)
  for (const held of set.held) console.log(`  held ${held.name}: ${held.reasons.join('; ')}`)
}
if (process.argv.includes('--write')) {
  const path = 'docs/releasing.md'
  writeFileSync(
    path,
    withReleaseBlocks(readFileSync(path, 'utf8'), releaseBlocks({ python, rust })),
  )
}
