// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-usage.ts [--report <file.md>]
// FR-USE1 and FR-USE2 (plan.md, M10): every public export is used by a usage test or excluded
// with a reason, and usage tests import lugos only through its entry points.
import { writeFileSync } from 'node:fs'
import { checkUsage } from './lib/usage.ts'

const result = checkUsage(process.cwd())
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
const excluded = result.coverage.flatMap((row) =>
  row.excluded.map(
    (item) => `- \`${row.package}\` \`${row.entry}\` \`${item.name}\`: ${item.reason}`,
  ),
)
if (excluded.length > 0) lines.push('', '## Exclusions', '', ...excluded)
const at = process.argv.indexOf('--report')
if (at !== -1 && process.argv[at + 1] !== undefined)
  writeFileSync(process.argv[at + 1] as string, `${lines.join('\n')}\n`)
if (!result.ok) process.exit(1)
