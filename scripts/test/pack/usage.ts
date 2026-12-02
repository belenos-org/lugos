// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/test/pack/usage.ts install [scratch]   (in the Bun image, after pack.ts)
//        bun|node scripts/test/pack/usage.ts run [scratch]  (on each runtime)
// FR-USE6 (plan.md, M10): the usage tests run against the installed archives: `bun test` on Bun,
// Vitest on Node, in the scratch install (default node_modules/.cache/lugos-pack).
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [command, scratch = 'node_modules/.cache/lugos-pack'] = process.argv.slice(2)
const target = resolve(scratch)
const runtime =
  process.versions.bun === undefined ? `node ${process.version}` : `bun ${process.versions.bun}`

if (command === 'install') {
  // Loaded here only: the lexer it uses is TypeScript that Node's type stripping refuses.
  const { installUsage } = await import('../../lib/usage-pack.ts')
  const { files, linked } = installUsage({ root: '.', sources: '.', target })
  console.log(
    `usage: ${files.length} usage test file(s) installed in ${scratch}/usage, linked ${linked.join(', ')}`,
  )
} else if (command === 'run') {
  const usage = join(target, 'usage')
  const tests = existsSync(usage)
    ? readdirSync(usage, { recursive: true }).filter((path) => String(path).endsWith('.test.ts'))
    : []
  if (tests.length === 0) {
    console.log(`usage: ${runtime}: no usage test installed`)
    process.exit(0)
  }
  const result =
    process.versions.bun === undefined
      ? spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run'], {
          cwd: target,
          stdio: 'inherit',
        })
      : spawnSync(process.execPath, ['test'], { cwd: target, stdio: 'inherit' })
  console.log(`usage: ${runtime}: ${result.status === 0 ? 'passed' : 'FAILED'}`)
  process.exit(result.status ?? 1)
} else {
  console.error('usage: expected install or run')
  process.exit(2)
}
