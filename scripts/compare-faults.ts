// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/compare-faults.ts [--out <file.md>]
// FR-USE4 (plan.md, M10): for every catalogue in scripts/faults/, compares the baseline report
// (docs/context/usage/<package>.baseline.json, the suite before M10) with the final one
// (<package>.final.json); fails naming each fault caught before and not caught after.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lostFaults } from './lib/faults.ts'

type Report = { reports: { id: string; outcome: string }[] }
const root = process.cwd()
const read = (path: string): Report => JSON.parse(readFileSync(join(root, path), 'utf8'))
const count = (report: Report, outcome: string) =>
  report.reports.filter((fault) => fault.outcome === outcome).length

const lines = [
  '# Fault reports before and after the usage suite (FR-USE4)',
  '',
  '| Package | Faults | Caught before | Caught after | Survived after | Lost |',
  '|---|---|---|---|---|---|',
]
let failed = false
const packages = readdirSync(join(root, 'scripts/faults'))
  .filter((name) => name.endsWith('.json'))
  .map((name) => name.slice(0, -'.json'.length))
  .sort()
for (const pkg of packages) {
  const baseline = `docs/context/usage/${pkg}.baseline.json`
  const final = `docs/context/usage/${pkg}.final.json`
  if (!existsSync(join(root, baseline)) || !existsSync(join(root, final))) {
    console.error(`compare-faults: ${pkg}: ${baseline} or ${final} is missing`)
    failed = true
    continue
  }
  const before = read(baseline)
  const after = read(final)
  const lost = lostFaults(before, after)
  for (const fault of lost) console.error(`compare-faults: ${pkg}: lost ${fault}`)
  if (lost.length > 0) failed = true
  const survivors = after.reports.filter((fault) => fault.outcome !== 'caught').map((f) => f.id)
  lines.push(
    `| \`${pkg}\` | ${after.reports.length} | ${count(before, 'caught')} of ${before.reports.length} | ${count(after, 'caught')} | ${survivors.length === 0 ? 0 : survivors.map((id) => `\`${id}\``).join(', ')} | ${lost.length === 0 ? 0 : lost.join(', ')} |`,
  )
}
const at = process.argv.indexOf('--out')
if (at !== -1 && process.argv[at + 1] !== undefined)
  writeFileSync(process.argv[at + 1] as string, `${lines.join('\n')}\n`)
else console.log(lines.join('\n'))
if (failed) process.exit(1)
