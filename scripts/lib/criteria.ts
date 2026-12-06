// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Criteria traceability (ADR 0003, section 5; FR-A3): every criterion ID of a milestone in exit
// has an acceptance test whose name starts with `<ID>:`, and every name with an ID-shaped prefix
// names an ID that a Criteria table lists.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { layoutOf, type Root, referenceFile } from './layout.ts'

export type Milestone = { name: string; status: string | null; ids: readonly string[] }
export type MilestoneReport = {
  name: string
  status: string | null
  enforced: boolean
  total: number
  missing: readonly string[]
}
export type CriteriaReport = {
  milestones: readonly MilestoneReport[]
  violations: readonly string[]
}
export type CheckResult = { exitCode: number; out: readonly string[]; err: readonly string[] }

const MILESTONE_HEADING = /^## (M(\d+))\b.*\bspecification\b/
const STATUS_LINE = /^\*\*Status:\*\*\s*(.*?)\s*$/
const ENFORCED_STATUS = /^(?:in exit|done)\b/i
const SEPARATOR_CELL = /^:?-+:?$/
/** The shape of a criterion ID at the start of a test name, such as `FR-B1:` or `D-1:`. */
export const ID_PREFIX = /^([A-Z]+(?:-[A-Z0-9]+)+):/

/**
 * Reads each milestone specification from `first` onward (M1 by default): its status and its
 * Criteria table IDs.
 */
export function parseMilestones(plan: string, first = 1): Milestone[] {
  const milestones: Milestone[] = []
  let current: { name: string; status: string | null; ids: string[] } | null = null
  let inCriteria = false
  for (const line of plan.split('\n')) {
    if (line.startsWith('## ')) {
      const heading = MILESTONE_HEADING.exec(line)
      current = null
      if (heading?.[1] !== undefined && Number(heading[2]) >= first) {
        current = { name: heading[1], status: null, ids: [] }
        milestones.push(current)
      }
      inCriteria = false
      continue
    }
    if (current === null) continue
    if (line.startsWith('### ')) {
      inCriteria = line.trim() === '### Criteria'
      continue
    }
    const status = STATUS_LINE.exec(line)
    if (status?.[1] !== undefined && current.status === null) {
      current.status = status[1]
      continue
    }
    if (!inCriteria || !line.trimStart().startsWith('|')) continue
    const id = line.split('|')[1]?.trim() ?? ''
    if (id !== '' && id !== 'ID' && !SEPARATOR_CELL.test(id)) current.ids.push(id)
  }
  return milestones
}

const REGEX_PRECEDERS = new Set('(,=:[!&|?{};+-*%<>~^'.split(''))

/**
 * Blanks comments and the contents of string, template and regular-expression literals with
 * spaces, keeping offsets, quotes and newlines. Code inside `${…}` substitutions stays visible.
 */
export function maskSource(source: string): string {
  const out = source.split('')
  const n = source.length
  const blank = (index: number): void => {
    if (out[index] !== '\n') out[index] = ' '
  }
  const substitutions: number[] = []
  let depth = 0
  let last = ''

  // Masks a template from `start` (just after a backtick or a closing `}`); returns where code resumes.
  const template = (start: number): number => {
    let j = start
    while (j < n) {
      const c = source[j]
      if (c === '\\') {
        blank(j)
        blank(j + 1)
        j += 2
      } else if (c === '`') {
        return j + 1
      } else if (c === '$' && source[j + 1] === '{') {
        substitutions.push(depth)
        return j + 2
      } else {
        blank(j)
        j += 1
      }
    }
    return n
  }

  let i = 0
  while (i < n) {
    const c = source[i] ?? ''
    const next = source[i + 1]
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') blank(i++)
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end === -1 ? n : end + 2
      while (i < stop) blank(i++)
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n && source[j] !== c && source[j] !== '\n') {
        if (source[j] === '\\') blank(j++)
        blank(j++)
      }
      i = source[j] === c ? j + 1 : j
      last = c
    } else if (c === '`') {
      i = template(i + 1)
      last = '`'
    } else if (c === '}' && substitutions.at(-1) === depth) {
      substitutions.pop()
      i = template(i + 1)
      last = '`'
    } else if (c === '/' && (last === '' || REGEX_PRECEDERS.has(last))) {
      let j = i + 1
      let inClass = false
      while (j < n && source[j] !== '\n' && (inClass || source[j] !== '/')) {
        if (source[j] === '\\') blank(j++)
        else if (source[j] === '[') inClass = true
        else if (source[j] === ']') inClass = false
        blank(j++)
      }
      i = j + 1
      last = '/'
    } else {
      if (c === '{') depth += 1
      if (c === '}') depth -= 1
      if (c.trim() !== '') last = c
      i += 1
    }
  }
  return out.join('')
}

const TEST_CALL = /(?<![\w$.])(?:test|it|describe)((?:\.\w+)*)\s*\(\s*(['"`])/g
const COVERING_MODIFIERS = new Set(['only', 'concurrent', 'sequential'])

/** The first string-literal argument of every `test`, `it` and `describe` call that runs. */
export function collectTestNames(source: string): string[] {
  const names: string[] = []
  for (const match of maskSource(source).matchAll(TEST_CALL)) {
    const modifiers = (match[1] ?? '').split('.').filter((modifier) => modifier !== '')
    if (!modifiers.every((modifier) => COVERING_MODIFIERS.has(modifier))) continue
    const quote = match[2] ?? ''
    const start = match.index + match[0].length
    let end = start
    while (end < source.length && source[end] !== quote) end += source[end] === '\\' ? 2 : 1
    const name = source.slice(start, end)
    if (quote === '`' && name.includes('${')) continue
    names.push(name)
  }
  return names
}

/**
 * Matches test names to criterion IDs; a name covers `X` only when it starts with `X:`. A name
 * whose ID-shaped prefix is neither a milestone's ID nor one of `known` (such as M0's) is a
 * violation, whatever the status.
 */
export function checkCriteria(
  milestones: readonly Milestone[],
  names: readonly string[],
  known: readonly string[] = [],
): CriteriaReport {
  const violations: string[] = []
  const listed = new Set([...known, ...milestones.flatMap((milestone) => milestone.ids)])
  for (const name of names) {
    const id = ID_PREFIX.exec(name)?.[1]
    if (id !== undefined && !listed.has(id)) {
      violations.push(`test "${name}" names ${id}, which no Criteria table lists`)
    }
  }
  const owners = new Map<string, string[]>()
  for (const milestone of milestones) {
    for (const id of milestone.ids) owners.set(id, [...(owners.get(id) ?? []), milestone.name])
  }
  for (const [id, where] of owners) {
    const distinct = [...new Set(where)]
    if (distinct.length > 1) {
      violations.push(`${id} appears in more than one milestone: ${distinct.join(', ')}`)
    } else if (where.length > 1) {
      violations.push(`${id} appears more than once in ${where[0]}`)
    }
  }
  const reports = milestones.map((milestone): MilestoneReport => {
    const enforced = milestone.status !== null && ENFORCED_STATUS.test(milestone.status)
    const missing = [...new Set(milestone.ids)].filter(
      (id) => !names.some((name) => name.startsWith(`${id}:`)),
    )
    if (enforced) {
      for (const id of missing) {
        violations.push(
          `${milestone.name} (${milestone.status}): ${id} has no test named "${id}: …"`,
        )
      }
    }
    return {
      name: milestone.name,
      status: milestone.status,
      enforced,
      total: new Set(milestone.ids).size,
      missing,
    }
  })
  return { milestones: reports, violations }
}

const TEST_ROOTS = ['examples/', 'scripts/test']
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'coverage'])

async function entries(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}

async function testFiles(at: Root): Promise<string[]> {
  const { repository, typescript } = layoutOf(at)
  const files: string[] = []
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await entries(directory)) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) await visit(path)
      } else if (entry.name.endsWith('.test.ts')) {
        files.push(path)
      }
    }
  }
  const packages = await entries(join(typescript, 'packages'))
  const roots = [
    ...packages
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(typescript, 'packages', entry.name, 'test')),
    ...TEST_ROOTS.map((directory) => referenceFile({ repository, typescript }, directory)),
  ]
  for (const directory of roots) await visit(directory)
  return files.sort()
}

/**
 * Runs the whole check on a repository: reads `docs/context/plan.md` and the test files.
 * `extraNames` are test names read elsewhere, such as the language implementations' titles that
 * `criteria-languages.ts` keeps.
 */
export async function runCriteriaCheck(
  root: Root,
  extraNames: readonly string[] = [],
): Promise<CheckResult> {
  const plan = await readFile(join(layoutOf(root).repository, 'docs/context/plan.md'), 'utf8')
  const milestones = parseMilestones(plan)
  const known = parseMilestones(plan, 0).flatMap((milestone) => milestone.ids)
  const names: string[] = [...extraNames]
  for (const file of await testFiles(root)) {
    names.push(...collectTestNames(await readFile(file, 'utf8')))
  }
  const report = checkCriteria(milestones, names, known)
  const out: string[] = []
  for (const milestone of report.milestones) {
    const status = milestone.status ?? 'no status'
    const covered = milestone.total - milestone.missing.length
    out.push(`criteria: ${milestone.name} (${status}): ${covered}/${milestone.total} covered`)
    if (!milestone.enforced && milestone.missing.length > 0) {
      out.push(
        `criteria: ${milestone.name} is not in exit; missing, listed only: ${milestone.missing.join(', ')}`,
      )
    }
  }
  const err = report.violations.map((violation) => `criteria: ${violation}`)
  return { exitCode: err.length === 0 ? 0 : 1, out, err }
}
