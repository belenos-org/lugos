// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE7 and FR-USE8 (plan.md, M10): what the usage documents must hold. A package README links
// its own usage folder; the cold-reader report (docs/context/usage/cold-reader.md) gives each
// numbered task a result row (`| NN | …`), and each row of a gap table (header with "Fixed in")
// starts its last cell with `<package> \`<usage test>\``, naming a usage test that exists.
import { posix } from 'node:path'
import { LANGUAGE_ROOTS } from './layout.ts'

/**
 * Whether a README links its usage folder by the repository URL of the current layout,
 * `…/tree/main/typescript/packages/<pkg>/test/usage` (ADR 0019): a README is published, so a
 * relative link or the URL of an earlier layout would not resolve.
 */
export function linksUsageTests(readme: string, pkg: string): boolean {
  const folder = posix.join(LANGUAGE_ROOTS.typescript, 'packages', pkg, 'test/usage')
  return readme.includes(`https://github.com/belenos-org/lugos/tree/main/${folder}`)
}

export function coldReaderGaps(
  report: string,
  exists: (pkg: string, name: string) => boolean,
): { tasks: number; unanswered: string[]; unknownTests: string[] } {
  const lines = report.split('\n')
  const tasks = lines
    .map((line) => /^(\d{1,2})\. \*\*/.exec(line)?.[1])
    .filter((id): id is string => id !== undefined)
    .map((id) => id.padStart(2, '0'))
  const answered = new Set(
    lines.map((line) => /^\| (\d{2}) \|/.exec(line)?.[1]).filter((id) => id !== undefined),
  )
  const unknownTests: string[] = []
  let inGaps = false
  for (const line of lines) {
    if (!line.startsWith('|')) {
      inGaps = false
      continue
    }
    if (line.includes('Fixed in')) {
      inGaps = true
      continue
    }
    if (!inGaps || line.startsWith('|---')) continue
    const cells = line.split('|').map((cell) => cell.trim())
    const fix = /^([a-z0-9-]+) `([a-z0-9-]+)`/.exec(cells.at(-2) ?? '')
    if (fix === null || !exists(fix[1] as string, fix[2] as string))
      unknownTests.push(fix === null ? (cells.at(-2) ?? '') : `${fix[1]} ${fix[2]}`)
  }
  return {
    tasks: tasks.length,
    unanswered: [...new Set(tasks)].filter((id) => !answered.has(id)),
    unknownTests,
  }
}
