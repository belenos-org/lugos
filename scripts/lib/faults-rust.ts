// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG39 (Rust part; ADR 0018, section 10): the M10 method for the Rust crates. A catalogue,
// `scripts/faults/rust/<name>.json`, translates the reference's `scripts/faults/<name>.json`:
// - a planted fault `{ id, translates, file, find, replace, guarantee }`, a unique replacement in
//   `rust/<name>/src/`, where `translates` is the reference fault's id, or `none` for a fault of
//   the Rust implementation alone;
// - a reason `{ translates, reason }` for a reference fault with no Rust counterpart.
// Every reference fault that the reference's tests catch (`docs/context/usage/<name>.final.json`)
// is translated or given a reason.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export type RustFault = {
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

/** The problems of `name`'s Rust catalogue in the tree at `root`; empty when it can run. */
export function catalogueProblems(root: string, name: string, faults: RustFault[]): string[] {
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
    if (!file.startsWith(`rust/${name}/src/`)) {
      problems.push(`${id}: ${file} is not under rust/${name}/src/`)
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

/** The failed tests of a `cargo test` output, as `<test binary>::<test function>`, in order. */
export function parseCargoFailures(output: string): string[] {
  const failures: string[] = []
  let binary = ''
  for (const line of output.split('\n')) {
    const running = /^\s*Running (?:tests|src)\/(\S+?)\.rs \(/.exec(line)
    if (running !== null) {
      binary = running[1] ?? ''
      continue
    }
    const failed = /^test (\S+) \.\.\. FAILED$/.exec(line.trim())
    if (failed !== null) failures.push(`${binary}::${failed[1]}`)
  }
  return [...new Set(failures)]
}
