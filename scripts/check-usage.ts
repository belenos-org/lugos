// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-usage.ts [--report <file.md>]
// FR-USE1 and FR-USE2 (plan.md, M10): every public export is used by a usage test or excluded
// with a reason, and usage tests import lugos only through its entry points. FR-LANG44 (Rust part):
// every item a Rust crate re-exports is used by a Rust usage test or excluded with a reason.
import { writeFileSync } from 'node:fs'
import { referenceLayout } from './lib/layout.ts'
import { checkUsage } from './lib/usage.ts'
import { checkPythonUsage } from './lib/usage-python.ts'
import { checkRustUsage } from './lib/usage-rust.ts'

const result = checkUsage(referenceLayout(process.cwd()))
const lines = [
  '# Export coverage of the usage tests',
  '',
  '| Package | Entry | Used | Excluded | Missing |',
  '|---|---|---|---|---|',
]
for (const row of result.coverage) {
  const total = row.used.length + row.excluded.length + row.missing.length
  console.log(
    `usage: ${row.package} ${row.entry}: ${row.used.length}/${total} used, ${row.excluded.length} excluded, ${row.missing.length} missing${row.missing.length > 0 ? ` (${row.missing.join(', ')})` : ''}`,
  )
  lines.push(
    `| \`${row.package}\` | \`${row.entry}\` | ${row.used.length} | ${row.excluded.length} | ${row.missing.length === 0 ? 0 : row.missing.map((name) => `\`${name}\``).join(', ')} |`,
  )
}
for (const violation of result.violations) {
  console.error(
    `usage: ${violation.file}:${violation.line}: imports "${violation.import}": a usage test imports lugos only through @lugos/* entry points`,
  )
}
// FR-LANG44, Python part: every name of each Python package's __all__.
const python = checkPythonUsage(process.cwd())
for (const row of python.rows) {
  const total = row.used.length + row.excluded.length + row.missing.length
  console.log(
    `usage: ${row.package}: ${row.used.length}/${total} used, ${row.excluded.length} excluded, ${row.missing.length} missing`,
  )
  lines.push(
    `| \`${row.package}\` | \`__all__\` | ${row.used.length} | ${row.excluded.length} | ${row.missing.length === 0 ? 0 : row.missing.map((name) => `\`${name}\``).join(', ')} |`,
  )
}
for (const problem of python.problems) console.error(`usage: ${problem}`)
const excluded = result.coverage.flatMap((row) =>
  row.excluded.map(
    (item) => `- \`${row.package}\` \`${row.entry}\` \`${item.name}\`: ${item.reason}`,
  ),
)
if (excluded.length > 0) lines.push('', '## Exclusions', '', ...excluded)
const at = process.argv.indexOf('--report')
if (at !== -1 && process.argv[at + 1] !== undefined)
  writeFileSync(process.argv[at + 1] as string, `${lines.join('\n')}\n`)
const rust = checkRustUsage(process.cwd())
for (const row of rust.coverage) {
  const total = row.used.length + row.excluded.length + row.missing.length
  console.log(
    `usage: ${row.crate} (rust): ${row.used.length}/${total} used, ${row.excluded.length} excluded, ${row.missing.length} missing`,
  )
}
for (const problem of rust.problems) console.error(`usage: ${problem}`)
if (!result.ok || python.problems.length > 0 || !rust.ok) process.exit(1)
