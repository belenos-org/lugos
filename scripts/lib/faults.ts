// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE3 (plan.md, M10): a fault catalogue lists source replacements, each breaking one stated
// guarantee. The runner plants each fault alone, rebuilds, runs the tests, records which tests
// failed, and restores the source, whatever happens; it rebuilds once more at the end, so that
// `dist/` matches the restored sources, and reports whether that final rebuild succeeded.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Fault = { id: string; file: string; find: string; replace: string; guarantee: string }
export type FaultOutcome = 'caught' | 'survived' | 'build-error' | 'error'
export type FaultReport = {
  id: string
  guarantee: string
  outcome: FaultOutcome
  failures: string[]
}
/** The fault reports, and whether the final rebuild left `dist/` matching the sources. */
export type FaultRun = { reports: FaultReport[]; rebuilt: boolean }
export type RunOptions = {
  root: string
  faults: readonly Fault[]
  build: () => { ok: boolean }
  test: () => { status: number; failures: string[] }
}

const occurrences = (text: string, find: string): number =>
  find === '' ? 0 : text.split(find).length - 1

/** The reasons a catalogue cannot run, one per faulty entry; empty when it can. */
export function validateCatalogue(root: string, faults: readonly Fault[]): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const fault of faults) {
    if (seen.has(fault.id)) {
      errors.push(`${fault.id}: the id is used twice`)
      continue
    }
    seen.add(fault.id)
    let text: string
    try {
      text = readFileSync(join(root, fault.file), 'utf8')
    } catch {
      errors.push(`${fault.id}: ${fault.file} cannot be read`)
      continue
    }
    const count = occurrences(text, fault.find)
    if (count === 0) errors.push(`${fault.id}: ${fault.file} does not contain its find text`)
    else if (count > 1) {
      errors.push(`${fault.id}: ${fault.file} contains its find text ${count} times, expected once`)
    } else if (fault.find === fault.replace) {
      errors.push(`${fault.id}: its replacement changes nothing`)
    }
  }
  return errors
}

/**
 * Writes each original source back (file paths relative to `root`), then rebuilds, so that
 * `dist/` matches the sources; used when the run is interrupted.
 */
export function restoreAndRebuild(
  root: string,
  originals: ReadonlyMap<string, string>,
  build: () => { ok: boolean },
): { ok: boolean } {
  for (const [file, text] of originals) writeFileSync(join(root, file), text)
  return build()
}

/** Plants each fault alone and reports what the tests did; the sources end as they started. */
export function runFaults(options: RunOptions): FaultRun {
  const reports: FaultReport[] = []
  let rebuilt = false
  try {
    for (const fault of options.faults) {
      const path = join(options.root, fault.file)
      const original = readFileSync(path, 'utf8')
      const report: FaultReport = {
        id: fault.id,
        guarantee: fault.guarantee,
        outcome: 'error',
        failures: [],
      }
      try {
        writeFileSync(
          path,
          original.replace(fault.find, () => fault.replace),
        )
        if (!options.build().ok) report.outcome = 'build-error'
        else {
          const result = options.test()
          report.outcome = result.status === 0 ? 'survived' : 'caught'
          report.failures = result.failures
        }
      } catch {
        report.outcome = 'error'
      } finally {
        writeFileSync(path, original)
      }
      reports.push(report)
    }
  } finally {
    rebuilt = options.build().ok
  }
  return { reports, rebuilt }
}

/** Every test a `bun test` run reports, once, under the file it belongs to (FR-USE5). */
export function parseTests(output: string): { file: string; name: string }[] {
  const tests: { file: string; name: string }[] = []
  const seen = new Set<string>()
  let file = ''
  for (const raw of output.split('\n')) {
    const line = raw.trim()
    // The closing summary repeats failures without their file: the list ends there.
    if (/^\d+ tests? failed:$/.test(line)) break
    const header = /^(\S+\.test\.[cm]?[jt]sx?):$/.exec(line)
    if (header !== null) {
      file = header[1] as string
      continue
    }
    const name = /^\((?:pass|fail)\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(line)?.[1]
    if (name === undefined || seen.has(`${file}\u0000${name}`)) continue
    seen.add(`${file}\u0000${name}`)
    tests.push({ file, name })
  }
  return tests
}

/** The names of the failed tests in `bun test` output, in order. */
export function parseFailures(output: string): string[] {
  const names = output
    .split('\n')
    .map((line) => /^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined)
  // bun test prints every failure again in its closing summary.
  return [...new Set(names)]
}

/** FR-USE4: the faults the baseline caught that the final report does not catch, with why. */
export function lostFaults(
  baseline: { reports: { id: string; outcome: string }[] },
  final: { reports: { id: string; outcome: string }[] },
): string[] {
  const after = new Map(final.reports.map((report) => [report.id, report.outcome]))
  return baseline.reports
    .filter((report) => report.outcome === 'caught' && after.get(report.id) !== 'caught')
    .map((report) => {
      const outcome = after.get(report.id)
      return `${report.id} (${outcome === undefined ? 'missing from the final report' : outcome})`
    })
    .sort()
}
