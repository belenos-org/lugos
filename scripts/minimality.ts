// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/minimality.ts <report.json>... [--out <file.md>]
// FR-USE5 (plan.md, M10): lists every test with the faults it alone catches, from the final
// fault reports written by `scripts/faults.ts --out`, and the exports its file alone covers.
import { readFileSync, writeFileSync } from 'node:fs'
import { referenceLayout } from './lib/layout.ts'
import { minimality, renderMinimality, type TestReport } from './lib/minimality.ts'
import { checkUsage } from './lib/usage.ts'

const args = process.argv.slice(2)
const at = args.indexOf('--out')
const out = at === -1 ? undefined : args[at + 1]
const paths = args.filter((_, index) => at === -1 || (index !== at && index !== at + 1))
if (paths.length === 0) {
  console.error('minimality: usage: bun scripts/minimality.ts <report.json>... [--out <file.md>]')
  process.exit(2)
}
const reports: TestReport[] = paths.map((path) => JSON.parse(readFileSync(path, 'utf8')))
for (const report of reports) {
  if (!Array.isArray(report.tests) || report.tests.length === 0) {
    console.error(
      `minimality: ${report.package}: the report lists no test; rerun scripts/faults.ts`,
    )
    process.exit(1)
  }
}
const rows = minimality(reports, checkUsage(referenceLayout(process.cwd())).files)
const text = renderMinimality(rows)
if (out === undefined) process.stdout.write(text)
else writeFileSync(out, text)
console.error(`minimality: ${rows.length} test(s) listed`)
