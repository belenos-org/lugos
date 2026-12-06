// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// check-criteria over the language implementations (ADR 0018, section 8; FR-LANG36): the title
// of each test of a language implementation (a Python test's docstring or a Rust test's first `///`
// paragraph, read as check-parity reads them) is a test name. A milestone whose specification carries `**Implementations:** <languages>`
// may have its criteria covered by the titles of those languages; for every other milestone a
// title is checked for existence only: an ID no Criteria table lists fails, but a title never
// covers a criterion, so a reference criterion whose last TypeScript test is removed is still
// reported missing (B3). A title with no ID prefix is not checked. The tests of the checks that
// py-check and rs-check run in their containers (`scripts/test/*.check.ts`, whose tools the Bun
// suite lacks) are test names too.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type CheckResult,
  collectTestNames,
  ID_PREFIX,
  parseMilestones,
  runCriteriaCheck,
} from './criteria.ts'
import { layoutOf, type Root } from './layout.ts'
import { readTestModules } from './parity.ts'

/** The languages whose test titles check-criteria reads. */
export const CRITERIA_LANGUAGES = ['python', 'rust']

const MILESTONE_HEADING = /^## (M\d+)\b.*\bspecification\b/
const IMPLEMENTATIONS_LINE = /^\*\*Implementations:\*\*\s*(.*?)\s*$/

/** The languages each milestone's specification names on its `**Implementations:**` line. */
export function parseImplementations(plan: string): Map<string, string[]> {
  const found = new Map<string, string[]>()
  let current: string | null = null
  for (const line of plan.split('\n')) {
    if (line.startsWith('## ')) {
      current = MILESTONE_HEADING.exec(line)?.[1] ?? null
      continue
    }
    const languages = IMPLEMENTATIONS_LINE.exec(line)?.[1]
    if (current !== null && languages !== undefined && !found.has(current)) {
      found.set(
        current,
        languages.split(',').map((language) => language.trim()),
      )
    }
  }
  return found
}

/**
 * The titles that check-criteria counts: those whose ID belongs to a milestone implemented in
 * their language, and those whose ID no milestone lists (so that the check names them).
 */
export function countedTitles(
  plan: string,
  titles: readonly { readonly language: string; readonly title: string }[],
): string[] {
  const owner = new Map<string, string>()
  for (const milestone of parseMilestones(plan, 0)) {
    for (const id of milestone.ids) owner.set(id, milestone.name)
  }
  const implementations = parseImplementations(plan)
  return titles.flatMap(({ language, title }) => {
    const id = ID_PREFIX.exec(title)?.[1]
    if (id === undefined) return []
    const milestone = owner.get(id)
    if (milestone === undefined) return [title]
    return implementations.get(milestone)?.includes(language) ? [title] : []
  })
}

/** The test names of `scripts/test/*.check.ts`, the checks the language containers run. */
async function containerCheckNames(root: string): Promise<string[]> {
  const directory = join(root, 'scripts/test')
  let files: string[]
  try {
    files = (await readdir(directory)).filter((name) => name.endsWith('.check.ts')).sort()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
  const names: string[] = []
  for (const file of files) {
    names.push(...collectTestNames(await readFile(join(directory, file), 'utf8')))
  }
  return names
}

/**
 * check-criteria over the reference's tests, the container checks' tests and the language
 * implementations' titles.
 */
export async function runLanguageCriteriaCheck(at: Root): Promise<CheckResult> {
  const root = layoutOf(at).repository
  const plan = await readFile(join(root, 'docs/context/plan.md'), 'utf8')
  const titles: { language: string; title: string }[] = []
  for (const language of CRITERIA_LANGUAGES) {
    for (const module of await readTestModules(root, language)) {
      for (const { title } of module.tests) if (title !== null) titles.push({ language, title })
    }
  }
  return runCriteriaCheck(at, [
    ...(await containerCheckNames(root)),
    ...countedTitles(plan, titles),
  ])
}
