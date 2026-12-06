// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/faults.ts <package> [--out <report.json>] [--only <id,id>]
// FR-USE3 (plan.md, M10): plants each fault of scripts/faults/<package>.json alone, rebuilds the
// package (its usage tests import the built entry point), runs packages/<package>/test, and
// reports which tests failed, with every test of the clean run (for the minimality report). Run it in the pinned Bun image, in a tree no one else is using:
// it edits the sources in place and restores them, also on SIGINT and SIGTERM, then rebuilds
// `dist/`. It exits non-zero when that last rebuild fails, since `dist/` may then be stale.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type Fault,
  parseFailures,
  parseTests,
  restoreAndRebuild,
  runFaults,
  validateCatalogue,
} from './lib/faults.ts'
import { referenceLayout, resolveReference } from './lib/layout.ts'

const layout = referenceLayout(process.cwd())
const root = layout.repository
const tree = layout.typescript
const pkg = process.argv[2]
if (pkg === undefined || pkg.startsWith('-')) {
  console.error(
    'faults: usage: bun scripts/faults.ts <package> [--out <report.json>] [--only <id,id>]',
  )
  process.exit(2)
}
const option = (name: string) => {
  const at = process.argv.indexOf(name)
  return at === -1 ? undefined : process.argv[at + 1]
}
let faults: Fault[] = JSON.parse(readFileSync(join(root, 'scripts/faults', `${pkg}.json`), 'utf8'))
const only = option('--only')
if (only !== undefined) {
  const ids = new Set(only.split(','))
  faults = faults.filter((fault) => ids.has(fault.id))
}
const errors = validateCatalogue(tree, faults)
for (const fault of faults) {
  if (!fault.file.startsWith(`packages/${pkg}/src/`))
    errors.push(`${fault.id}: ${fault.file} is not under packages/${pkg}/src/`)
}
if (errors.length > 0) {
  for (const error of errors) console.error(`faults: ${pkg}: ${error}`)
  process.exit(1)
}

const build = () => {
  const result = spawnSync(
    process.execPath,
    [join(root, 'node_modules/typescript/bin/tsc'), '-b', `packages/${pkg}/tsconfig.build.json`],
    {
      cwd: tree,
      encoding: 'utf8',
    },
  )
  return { ok: result.status === 0 }
}
const test = () => {
  const result = spawnSync(process.execPath, ['test', resolveReference(`packages/${pkg}/test`)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  const output = `${result.stdout}\n${result.stderr}`
  const failures = parseFailures(output)
  if (result.status === null) return { status: 1, failures: [...failures, '(timeout)'], tests: [] }
  return { status: result.status, failures, tests: parseTests(output) }
}

const stale = () =>
  console.error(
    `faults: ${pkg}: the rebuild after restoring the sources failed: dist/ may not match them; run the build again`,
  )
// Restored and rebuilt on interruption, whatever fault is planted.
const originals = new Map(
  faults.map((fault) => [fault.file, readFileSync(join(tree, fault.file), 'utf8')]),
)
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!restoreAndRebuild(tree, originals, build).ok) stale()
    process.exit(130)
  })
}

if (!build().ok) {
  console.error(`faults: ${pkg}: the package does not build before any fault is planted`)
  process.exit(1)
}
const clean = test()
if (clean.status !== 0) {
  console.error(
    `faults: ${pkg}: the suite fails before any fault is planted: ${clean.failures.join('; ')}`,
  )
  process.exit(1)
}
const { reports, rebuilt } = runFaults({ root: tree, faults, build, test })
const count = (outcome: string) => reports.filter((report) => report.outcome === outcome).length
for (const report of reports) {
  console.log(
    `faults: ${pkg}: ${report.id}: ${report.outcome}${report.failures.length > 0 ? ` (${report.failures.length} failing test(s))` : ''}`,
  )
}
console.log(
  `faults: ${pkg}: ${reports.length} fault(s): ${count('caught')} caught, ${count('survived')} survived, ${count('build-error')} build error(s), ${count('error')} error(s)`,
)
const out = option('--out')
if (out !== undefined)
  writeFileSync(out, `${JSON.stringify({ package: pkg, tests: clean.tests, reports }, null, 2)}\n`)
if (!rebuilt) {
  stale()
  process.exit(1)
}
