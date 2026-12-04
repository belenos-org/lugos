// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG39 (Python part; ADR 0018, section 10): the M10 method for the Python packages. A
// catalogue, `scripts/faults/python/<name>.json`, translates the reference's
// `scripts/faults/<name>.json`:
// - a planted fault `{ id, translates, file, find, replace, guarantee }`, a unique replacement in
//   `python/<name>/src/`, where `translates` is the reference fault's id, or `none` for a fault of
//   the Python implementation alone;
// - a reason `{ translates, reason }` for a reference fault with no Python counterpart.
// Every reference fault that the reference's tests catch (`docs/context/usage/<name>.final.json`)
// is translated or given a reason. The format is the Rust catalogues' (T18), so that one report
// reads both.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export type PythonFault = {
  id?: string
  translates: string
  file?: string
  find?: string
  replace?: string
  guarantee?: string
  reason?: string
}

const occurrences = (text: string, find: string): number =>
  find === '' ? 0 : text.split(find).length - 1

/** The problems of `name`'s Python catalogue in the tree at `root`; empty when it can run. */
export function catalogueProblems(root: string, name: string, faults: PythonFault[]): string[] {
  const reference: { id: string }[] = JSON.parse(
    readFileSync(join(root, 'scripts/faults', `${name}.json`), 'utf8'),
  )
  const known = new Set(reference.map((fault) => fault.id))
  const report: { reports: { id: string; outcome: string }[] } = JSON.parse(
    readFileSync(join(root, 'docs/context/usage', `${name}.final.json`), 'utf8'),
  )
  const problems: string[] = []
  const ids = new Set<string>()
  const answered = new Set<string>()
  for (const fault of faults) {
    if (fault.translates !== 'none' && !known.has(fault.translates)) {
      problems.push(
        `${fault.id ?? fault.translates}: translates ${fault.translates}, which scripts/faults/${name}.json does not list`,
      )
      continue
    }
    if (fault.reason !== undefined) {
      if ([fault.id, fault.file, fault.find, fault.replace].some((field) => field !== undefined))
        problems.push(
          `${fault.translates}: a reason entry plants nothing: it has no id, file, find or replace`,
        )
      else if (fault.reason.trim() === '')
        problems.push(`${fault.translates}: a reason entry needs a reason`)
      else answered.add(fault.translates)
      continue
    }
    const { id, file, find, replace, guarantee } = fault
    if (id === undefined || file === undefined || find === undefined || replace === undefined) {
      problems.push(`${id ?? fault.translates}: a planted fault needs id, file, find and replace`)
      continue
    }
    if (ids.has(id)) {
      problems.push(`${id}: the id is used twice`)
      continue
    }
    ids.add(id)
    if (!file.startsWith(`python/${name}/src/`)) {
      problems.push(`${id}: ${file} is not under python/${name}/src/`)
      continue
    }
    if (guarantee === undefined || guarantee.trim() === '')
      problems.push(`${id}: a planted fault states the guarantee it breaks`)
    let text: string
    try {
      text = readFileSync(join(root, file), 'utf8')
    } catch {
      problems.push(`${id}: ${file} cannot be read`)
      continue
    }
    const count = occurrences(text, find)
    if (count === 0) problems.push(`${id}: ${file} does not contain its find text`)
    else if (count > 1)
      problems.push(`${id}: ${file} contains its find text ${count} times, expected once`)
    else if (find === replace) problems.push(`${id}: its replacement changes nothing`)
    else answered.add(fault.translates)
  }
  for (const { id, outcome } of report.reports) {
    if (outcome === 'caught' && !answered.has(id))
      problems.push(
        `${id}: a reference fault the reference tests catch has no translated fault and no reason`,
      )
  }
  return problems
}

/** The failed tests of a `python -m unittest` output, as `module.Class.test`, once each, in order. */
export function parseUnittestFailures(output: string): string[] {
  const failures: string[] = []
  for (const line of output.split('\n')) {
    const failed = /^(?:FAIL|ERROR): \S+ \(([\w.]+)\)/.exec(line)
    if (failed?.[1] !== undefined) failures.push(failed[1])
  }
  return [...new Set(failures)]
}
