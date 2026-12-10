// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Frozen files with an amendment table (FR-GOV1, amended in M16 T1; ADR 0020 §1): a file may
// differ from its recorded hash only if the table lists it with its SHA-256 after the change and
// the decision that allows it, so that the frozen state moves to the listed hashes, no further.

/** A file that may differ from its recorded hash: its SHA-256 after the change, and the decision. */
export type Amendment = { readonly sha256: string; readonly decision: string }

/**
 * The problems of the `current` hashes against the `recorded` ones and the amendment table, each
 * naming the file: a change, addition or removal the table does not list, a listed hash that is
 * not the file's, and a listed file that equals its recorded hash.
 */
export function checkAmendedHashes(
  recorded: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
  amended: Readonly<Record<string, Amendment>>,
): string[] {
  const problems: string[] = []
  const paths = [...new Set([...Object.keys(recorded), ...Object.keys(current)])].sort()
  for (const path of paths) {
    const before = recorded[path]
    const now = current[path]
    const listed = amended[path]
    if (before === now) {
      if (listed !== undefined) {
        problems.push(`${path}: listed in the amendment table, but equal to its recorded hash`)
      }
    } else if (listed === undefined) {
      const what =
        before === undefined
          ? 'added'
          : now === undefined
            ? 'removed'
            : 'differs from its recorded hash'
      problems.push(`${path}: ${what} and the amendment table does not list it`)
    } else if (listed.sha256 !== now) {
      problems.push(
        `${path}: its SHA-256 is ${now}, but the amendment table lists ${listed.sha256}`,
      )
    }
  }
  return problems
}

/** The core's exact non-test line count that FR-GOV1 holds, and the decision that set it. */
export type CoreLines = { readonly lines: number; readonly decision: string }

/**
 * FR-GOV1 as amended by the maintainer's row approving M20 (ADR 0025 §10; FR-MED22): the
 * amendment table may list `api/core.d.ts`, and the core's line count may move from `base`, only
 * under the decisions row titled `row`, which the decision cites in quotes.
 */
export function coreAmendmentProblems(
  amended: Readonly<Record<string, Amendment>>,
  coreLines: CoreLines,
  base: number,
  row: string,
): string[] {
  const problems: string[] = []
  const cites = (decision: string) => decision.includes(`"${row}"`)
  const api = amended['api/core.d.ts']
  if (api !== undefined && !cites(api.decision)) {
    problems.push(`api/core.d.ts: amended under "${api.decision}", not under decisions "${row}"`)
  }
  if (coreLines.lines !== base && !cites(coreLines.decision)) {
    problems.push(
      `CORE_LINES: ${coreLines.lines}, moved from ${base} under "${coreLines.decision}", not under decisions "${row}"`,
    )
  }
  return problems
}
