// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Licence allow-list and package-name deny-list (ADR 0001, section 6).
import type { Closure } from './sbom.ts'

export const ALLOWED_LICENCES: ReadonlySet<string> = new Set(
  ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CECILL-B', 'CECILL-C'].map(
    (id) => id.toUpperCase(),
  ),
)

/** Refused whatever their licence: they bundle a hosted gateway (no hosted default). */
export const isDeniedName = (name: string): boolean =>
  name === '@ai-sdk/gateway' || name.startsWith('@vercel/')

export type LicenceEntry = { name: string; license: unknown }
export type LicenceViolation = { name: string; reason: string }

/**
 * Licences allowed for one named package only, beside the allow-list (the root `AGENTS.md` and
 * ADR 0001, section 6, as amended on 2026-12-04). `Unicode-3.0` covers the Unicode data tables
 * of `unicode-ident`, which every procedural macro needs at build time (maintainer, 4 Dec, D1 of
 * ADR 0018). `PSF-2.0` covers `typing-extensions` on PyPI, which FastAPI and pydantic need
 * (maintainer, 12 Dec, ADR 0029 §3). Any other package under one of these licences, and either
 * package under any other licence outside the allow-list, still fails.
 */
export type LicenceException = {
  ecosystem: 'cargo' | 'pypi'
  name: string
  licence: string
  decision: string
}
export const LICENCE_EXCEPTIONS: readonly LicenceException[] = [
  {
    ecosystem: 'cargo',
    name: 'unicode-ident',
    licence: 'Unicode-3.0',
    decision: 'maintainer, 2026-12-04 (ADR 0018, D1; ADR 0001, section 6, amendment)',
  },
  {
    ecosystem: 'pypi',
    name: 'typing-extensions',
    licence: 'PSF-2.0',
    decision: 'maintainer, 2026-12-12 (ADR 0029, section 3; ADR 0001, section 6, amendment)',
  },
]

/** The licences the exception table adds for one package of one ecosystem. */
export const exceptionsFor = (
  ecosystem: LicenceException['ecosystem'],
  name: string,
): Set<string> =>
  new Set(
    LICENCE_EXCEPTIONS.filter((row) => row.ecosystem === ecosystem && row.name === name).map(
      (row) => row.licence.toUpperCase(),
    ),
  )

/**
 * Evaluates an SPDX expression: OR needs one allowed side, AND needs both.
 * `WITH` exceptions, unknown identifiers and malformed expressions are refused. `extra` holds the
 * upper-cased identifiers the exception table allows for this package only.
 */
export function isLicenceAllowed(
  expression: unknown,
  extra: ReadonlySet<string> = new Set(),
): boolean {
  if (typeof expression !== 'string') return false
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? []
  let position = 0

  // Each parser returns true/false for allowed, or null for a malformed expression.
  const parseOr = (): boolean | null => {
    let result = parseAnd()
    while (result !== null && tokens[position]?.toUpperCase() === 'OR') {
      position++
      const right = parseAnd()
      result = right === null ? null : result || right
    }
    return result
  }
  const parseAnd = (): boolean | null => {
    let result = parseAtom()
    while (result !== null && tokens[position]?.toUpperCase() === 'AND') {
      position++
      const right = parseAtom()
      result = right === null ? null : result && right
    }
    return result
  }
  const parseAtom = (): boolean | null => {
    const token = tokens[position++]
    if (token === undefined || token === ')') return null
    if (token === '(') {
      const inner = parseOr()
      return tokens[position++] === ')' ? inner : null
    }
    if (['AND', 'OR'].includes(token.toUpperCase())) return null
    if (tokens[position]?.toUpperCase() === 'WITH') {
      position += 2
      return false
    }
    return ALLOWED_LICENCES.has(token.toUpperCase()) || extra.has(token.toUpperCase())
  }

  const result = parseOr()
  return result === true && position === tokens.length
}

export function checkLicences(
  entries: readonly LicenceEntry[],
  lockNames: readonly string[],
): LicenceViolation[] {
  const violations: LicenceViolation[] = []
  const installed = new Set<string>()
  for (const { name, license } of entries) {
    installed.add(name)
    if (isDeniedName(name)) {
      violations.push({ name, reason: 'package name is on the deny-list' })
    } else if (!isLicenceAllowed(license)) {
      violations.push({
        name,
        reason: `licence ${JSON.stringify(license)} is not in the allow-list`,
      })
    }
  }
  for (const name of lockNames) {
    if (!installed.has(name) && isDeniedName(name)) {
      violations.push({ name, reason: 'package name is on the deny-list (bun.lock)' })
    }
  }
  return violations
}

type BunLicenceReport = Record<string, ReadonlyArray<{ name: string; license?: unknown }>>

/** Flattens `bun pm licenses --json`, which groups packages by licence string. */
export const entriesFromBunReport = (report: BunLicenceReport): LicenceEntry[] =>
  Object.entries(report).flatMap(([group, packages]) =>
    packages.map(({ name, license }) => ({ name, license: license ?? group })),
  )

/** Every resolved package name in bun.lock, including optional packages for other platforms. */
export function namesFromBunLock(text: string): string[] {
  const json = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1')) as {
    packages?: Record<string, readonly unknown[]>
  }
  return Object.values(json.packages ?? {}).flatMap((entry) => {
    const resolved = entry[0]
    if (typeof resolved !== 'string') return []
    const at = resolved.lastIndexOf('@')
    return [at > 0 ? resolved.slice(0, at) : resolved]
  })
}

export type ClosureLicenceViolation = {
  package: string
  component: string
  version: string
  licence: unknown
}

/** FR-SB2: every component of each package's runtime closure has an allowed licence. */
export const checkClosureLicences = (closures: readonly Closure[]): ClosureLicenceViolation[] =>
  closures.flatMap((closure) =>
    closure.components
      .filter((component) => !isLicenceAllowed(component.licence))
      .map(({ name, version, licence }) => ({
        package: closure.root.name,
        component: name,
        version,
        licence,
      })),
  )

export const formatClosureViolation = (violation: ClosureLicenceViolation): string =>
  `${violation.package}: component ${violation.component}@${violation.version} has licence ${JSON.stringify(violation.licence)}, which is not in the allow-list`
