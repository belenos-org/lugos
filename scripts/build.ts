// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/build.ts [--check]   or   node scripts/build.ts [--check]
// Empties every package's `dist` (so a deleted source leaves no stale declaration in the API
// snapshot), builds every package with `tsc -b tsconfig.build.json`, stamps the SPDX header on the emitted
// files that lack it (lugos-fxs.16), then fails naming any emitted file still without it.
// `--check` skips the build and only checks. Only node:* APIs, so it runs under Bun and Node.
import { spawnSync } from 'node:child_process'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { checkDist, stampDist } from './lib/dist.ts'
import { referenceLayout } from './lib/layout.ts'

const layout = referenceLayout(process.cwd())
const root = layout.typescript

if (!process.argv.includes('--check')) {
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      rmSync(join(root, 'packages', entry.name, 'dist'), { recursive: true, force: true })
    }
  }
  const tsc = join(layout.repository, 'node_modules/typescript/bin/tsc')
  const build = spawnSync(process.execPath, [tsc, '-b', 'tsconfig.build.json'], {
    cwd: root,
    stdio: 'inherit',
  })
  if (build.status !== 0) {
    console.error(`build: tsc -b failed (${build.error?.message ?? `exit ${build.status}`})`)
    process.exit(1)
  }
  const stamped = await stampDist(root)
  console.log(`build: stamped the SPDX header on ${stamped.length} emitted file(s)`)
}

const violations = await checkDist(root)
for (const { path, reason } of violations) console.error(`build: ${path}: ${reason}`)
console.log(`build: ${violations.length} emitted file(s) without the SPDX header`)
process.exitCode = violations.length === 0 ? 0 : 1
