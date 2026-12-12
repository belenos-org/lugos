// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG34 (ADR 0018, section 8): the licence allow-list of ADR 0001, section 6, over the Python
// tree: the third-party packages of python/uv.lock (the build backend included: it is pinned in
// the dev group) and the installed metadata of both environments. Text only: no TOML parser.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type ClosureLicenceViolation, exceptionsFor, isLicenceAllowed } from './licences.ts'
import type { Closure } from './sbom.ts'

export type LockedPackage = { name: string; version: string }
export type DistMetadata = {
  name: string
  version: string
  licenseExpression: string | null
  license: string | null
  classifiers: readonly string[]
}
/** An environment's installed distributions, or `null` when the environment does not exist. */
export type PythonEnvironment = { path: string; dists: readonly DistMetadata[] | null }
export type PythonLicenceViolation = { package: string; version: string; reason: string }

/**
 * The closed table of licence classifiers read when a distribution has neither a
 * `License-Expression` nor an SPDX `License` field. Only classifiers naming one licence exactly
 * are listed ("BSD License" names none).
 */
export const LICENCE_CLASSIFIERS: Readonly<Record<string, string>> = {
  'License :: OSI Approved :: MIT License': 'MIT',
  'License :: OSI Approved :: Apache Software License': 'Apache-2.0',
  'License :: OSI Approved :: ISC License (ISCL)': 'ISC',
  'License :: OSI Approved :: BSD Zero Clause License (0BSD)': '0BSD',
  'License :: CeCILL-B Free Software License Agreement (CECILL-B)': 'CECILL-B',
  'License :: CeCILL-C Free Software License Agreement (CECILL-C)': 'CECILL-C',
}

/** PEP 503 normalisation: `Uv_Build` and `uv.build` are `uv-build`. */
export const normalisePythonName = (name: string): string =>
  name.toLowerCase().replace(/[-_.]+/g, '-')

/** The packages of uv.lock that come from an index: the workspace's own packages are skipped. */
export function lockedPythonPackages(uvLock: string): LockedPackage[] {
  const packages: LockedPackage[] = []
  for (const block of uvLock.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const body = block.split(/^\[/m)[0] ?? ''
    const name = /^name\s*=\s*"([^"]+)"/m.exec(body)?.[1]
    const version = /^version\s*=\s*"([^"]+)"/m.exec(body)?.[1]
    const source = /^source\s*=\s*\{\s*(\w+)/m.exec(body)?.[1]
    if (name === undefined || version === undefined) continue
    if (source === 'virtual' || source === 'editable' || source === 'directory') continue
    packages.push({ name: normalisePythonName(name), version })
  }
  return packages
}

/** The header fields of a core-metadata file (`METADATA`); the description after them is skipped. */
export function parseDistMetadata(text: string): DistMetadata {
  const header = text.split(/\r?\n\r?\n/)[0] ?? ''
  const fields = header.split(/\r?\n/).flatMap((line) => {
    const match = /^([A-Za-z-]+):\s?(.*)$/.exec(line)
    return match ? [{ key: match[1]?.toLowerCase() ?? '', value: match[2]?.trim() ?? '' }] : []
  })
  const first = (key: string): string | null =>
    fields.find((field) => field.key === key)?.value ?? null
  return {
    name: normalisePythonName(first('name') ?? ''),
    version: first('version') ?? '',
    licenseExpression: first('license-expression'),
    license: first('license'),
    classifiers: fields.filter(({ key }) => key === 'classifier').map(({ value }) => value),
  }
}

/** Why `dist` breaks the allow-list and its exception table, or null when its licence is allowed. */
function licenceProblem(dist: DistMetadata): string | null {
  const extra = exceptionsFor('pypi', dist.name)
  if (dist.licenseExpression !== null) {
    return isLicenceAllowed(dist.licenseExpression, extra)
      ? null
      : `licence ${JSON.stringify(dist.licenseExpression)} is not in the allow-list`
  }
  if (dist.license !== null && isLicenceAllowed(dist.license, extra)) return null
  const classifiers = dist.classifiers.filter((value) => value.startsWith('License ::'))
  const unknown = classifiers.find((value) => {
    const spdx = LICENCE_CLASSIFIERS[value]
    return spdx === undefined || !isLicenceAllowed(spdx, extra)
  })
  if (unknown !== undefined) {
    return `licence classifier ${JSON.stringify(unknown)} is not in the allow-list`
  }
  if (classifiers.length > 0) return null
  return 'has no licence metadata: no License-Expression, no SPDX License field, no known licence classifier'
}

/**
 * Every installed distribution of each environment has an allowed licence, each environment
 * exists, and every locked package is installed in one of them, so none escapes the check.
 */
export function checkPythonLicences(
  locked: readonly LockedPackage[],
  environments: readonly PythonEnvironment[],
): PythonLicenceViolation[] {
  const violations: PythonLicenceViolation[] = []
  const installed = new Set<string>()
  for (const { path, dists } of environments) {
    if (dists === null) {
      violations.push({
        package: path,
        version: '',
        reason: 'environment is missing: run scripts/ci-local.sh install',
      })
      continue
    }
    for (const dist of dists) {
      installed.add(`${dist.name}@${dist.version}`)
      const problem = licenceProblem(dist)
      if (problem !== null) {
        violations.push({
          package: dist.name,
          version: dist.version,
          reason: `${problem} (${path})`,
        })
      }
    }
  }
  for (const { name, version } of locked) {
    if (!installed.has(`${name}@${version}`)) {
      violations.push({
        package: name,
        version,
        reason: 'is locked in python/uv.lock but installed in no environment',
      })
    }
  }
  return violations
}

/** The distributions installed in a virtual environment, from its `*.dist-info/METADATA` files. */
export async function readEnvironment(path: string): Promise<PythonEnvironment> {
  const lib = await readdir(join(path, 'lib')).catch(() => null)
  if (lib === null) return { path, dists: null }
  const dists: DistMetadata[] = []
  for (const python of lib.filter((name) => name.startsWith('python')).sort()) {
    const sitePackages = join(path, 'lib', python, 'site-packages')
    for (const entry of (await readdir(sitePackages).catch(() => [])).sort()) {
      if (!entry.endsWith('.dist-info')) continue
      const text = await readFile(join(sitePackages, entry, 'METADATA'), 'utf8').catch(() => null)
      if (text !== null) dists.push(parseDistMetadata(text))
    }
  }
  return { path, dists }
}

/** The closure check of ADR 0013, section 6 for one wheel's SBOM: the exception table applies. */
export const checkPythonClosureLicences = (
  closures: readonly Closure[],
): ClosureLicenceViolation[] =>
  closures.flatMap((closure) =>
    closure.components
      .filter(
        (component) => !isLicenceAllowed(component.licence, exceptionsFor('pypi', component.name)),
      )
      .map(({ name, version, licence }) => ({
        package: closure.root.name,
        component: name,
        version,
        licence,
      })),
  )
