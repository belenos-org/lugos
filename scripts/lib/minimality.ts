// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE5 (plan.md, M10): each test with the faults it alone catches (from the final fault
// reports) and the exports its file alone covers (from check-usage). A test with neither is merged,
// deleted or kept with a recorded reason; the reasons found in the test itself are given here:
// a criterion ID it carries, a regression its title names (an issue id or "regression"), or a
// contract or conformance case. Other reasons are recorded in docs/context/usage/<package>.md.
import type { FileUses } from './usage.ts'

export type TestReport = {
  package: string
  tests: { file: string; name: string }[]
  reports: { id: string; outcome: string; failures: string[] }[]
}
export type MinimalityRow = {
  package: string
  file: string
  name: string
  faults: string[]
  exports: string[]
  reason?: string
}

const CRITERION = /\b(?:N?FR-[A-Z0-9]+(?:-[A-Z0-9]+)*)\b/g

export function minimality(
  reports: readonly TestReport[],
  files: readonly FileUses[],
): MinimalityRow[] {
  const users = new Map<string, string[]>()
  for (const { file, uses } of files) {
    for (const use of uses) users.set(use, [...(users.get(use) ?? []), file])
  }
  const rows: MinimalityRow[] = []
  for (const report of reports) {
    const alone = new Map<string, string[]>()
    for (const fault of report.reports) {
      const failing = [...new Set(fault.failures)].filter((name) => name !== '(timeout)')
      if (fault.outcome !== 'caught' || failing.length !== 1) continue
      const name = failing[0] as string
      alone.set(name, [...(alone.get(name) ?? []), fault.id])
    }
    for (const test of report.tests) {
      const exports = [...users]
        .filter(([, using]) => using.length === 1 && using[0] === test.file)
        .map(([use]) => use)
        .sort()
      const row: MinimalityRow = {
        package: report.package,
        file: test.file,
        name: test.name,
        faults: alone.get(test.name) ?? [],
        exports,
      }
      const criteria = test.name.match(CRITERION)
      if (criteria !== null) row.reason = `carries ${[...new Set(criteria)].join(', ')}`
      else if (/\blugos-[a-z0-9]+(?:\.[0-9]+)?\b/.test(test.name))
        row.reason = `guards a regression (${test.name.match(/\blugos-[a-z0-9]+(?:\.[0-9]+)?\b/g)?.join(', ')})`
      else if (/\bregression\b/i.test(test.name)) row.reason = 'guards a regression'
      else if (/\/test\/(?:contracts|conformance)\//.test(test.file))
        row.reason = 'a contract or conformance case'
      rows.push(row)
    }
  }
  return rows
}

const bare = (row: MinimalityRow) =>
  row.faults.length === 0 && row.exports.length === 0 && row.reason === undefined

export function renderMinimality(rows: readonly MinimalityRow[]): string {
  const cell = (items: readonly string[]) =>
    items.length === 0 ? '—' : items.map((item) => `\`${item}\``).join(', ')
  const flagged = rows.filter(bare).length
  return [
    '# Minimality of the test suite (FR-USE5)',
    '',
    `${flagged} of ${rows.length} tests have no fault, no export and no automatic reason; each is justified in its package registry (\`docs/context/usage/<package>.md\`) or removed.`,
    '',
    '"Faults alone": catalogue faults this test alone fails. "Exports alone": exports that no other usage file uses (counted per file).',
    '',
    '| Package | File | Test | Faults alone | Exports alone | Reason |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      (row) =>
        `| \`${row.package}\` | \`${row.file}\` | ${row.name.replaceAll('|', '\\|')} | ${cell(row.faults)} | ${cell(row.exports)} | ${bare(row) ? '**none**' : (row.reason ?? '—')} |`,
    ),
    '',
  ].join('\n')
}
